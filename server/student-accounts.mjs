import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { digest, isToken, randomToken } from './session.mjs';
import { UpstreamError } from './supabase.mjs';
import { googleAuthorization, googleIdentity } from './student-google.mjs';
import { validStudentPassword, passwordLengthMessage, passwordMismatchMessage } from '../js/student-password.js';

const privileged = { privileged: true };
const flowSeconds = 1800;
const emailValue = input => typeof input === 'string' ? input.trim().toLowerCase() : '';
const validEmail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export function authSessionId(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).session_id;
  } catch {
    return null;
  }
}

export function studentAccounts(config, context) {
  const {call, rpc, sessions, acceptAttempt, body, json, fail, validUntil, isId,
    getCookie, sessionCookies, asset} = context;
  const prefix = config.development ? 'training-' : '__Host-training-';
  const flowName = prefix + 'account-flow';
  const recoveryName = prefix + 'account-recovery';
  const inviteName = prefix + 'account-invite';
  const googleName = prefix + 'account-google';
  const flowKey = createHmac('sha256', config.sessionKey).update('student-account-flow-v1').digest();
  const callback = config.origin + '/conta/retorno';
  const invalid = 'Não foi possível entrar. Verifique seus dados.';
  const inviteError = 'Convite indisponível. Confira o endereço ou fale com o treinador.';
  const recoveryNotice = 'Se a conta puder receber a mensagem, enviaremos as instruções de recuperação.';
  const confirmationNotice = 'Confira seu e-mail no mesmo navegador. Se já tiver uma conta, entre com a senha que você usava ou recupere o acesso.';
  const inviteMessages = {
    expired:[410,'Este convite expirou. Peça um novo convite ao treinador.'],
    canceled:[410,'Este convite foi cancelado. Peça um novo convite ao treinador.'],
    used:[409,'Este convite já foi utilizado. Entre com a conta que você criou.'],
  };

  function wrap(name, payload, duration) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', flowKey, iv);
    cipher.setAAD(Buffer.from(name));
    const data = Buffer.concat([cipher.update(JSON.stringify({...payload, until:Date.now()+duration*1000})),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');
  }

  function unwrap(request, name) {
    const value = getCookie(request,name,/^[\w-]{40,3600}$/);
    if (!value) return null;
    try {
      const data = Buffer.from(value,'base64url');
      const decipher = createDecipheriv('aes-256-gcm',flowKey,data.subarray(0,12));
      decipher.setAAD(Buffer.from(name));
      decipher.setAuthTag(data.subarray(12,28));
      const payload = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString());
      return payload.until>Date.now() ? payload : null;
    } catch {
      return null;
    }
  }

  const flowCookie = (name,value,age,sameSite='Lax') =>
    name+'='+value+'; Path=/; HttpOnly; SameSite='+sameSite+'; Max-Age='+age+(config.development?'':'; Secure');
  const permit = invite => createHmac('sha256',flowKey).update('signup:'+invite).digest('base64url');
  const redirect = (response,location) => response.writeHead(303,{Location:location}).end();
  const authDenied = error => error instanceof UpstreamError && [400,401,403,404,422].includes(error.status);
  const invitation = code => rpc('student_invitation_onboarding',{code},privileged);

  function invitationReady(details) {
    if (details?.state==='valid') return;
    fail(...(inviteMessages[details?.state] || [404,inviteError]));
  }

  function checkPassword(input) {
    if (!validStudentPassword(input.password)) fail(400,passwordLengthMessage);
    if (input.password!==input.confirmation) fail(400,passwordMismatchMessage);
  }

  async function logo(request) {
    const token = unwrap(request,inviteName)?.token;
    if (!isToken(token)) return null;
    const details = await invitation(digest(token));
    return details?.state==='valid' ? details.logo : null;
  }

  async function startSession(request, response, tokens, inviteDigest, opensSheet=false, google) {
    if (!tokens?.access_token || !tokens.refresh_token) fail(401,invalid);
    let accepted = false;
    try {
      const user = await call('/auth/v1/user',{token:tokens.access_token});
      if (!isId(user?.id) || !user.email_confirmed_at) fail(401,invalid);
      if (google && (emailValue(user.email)!==google.mailbox ||
        !user.identities?.some(item=>item.provider==='google' && item.id===google.subject))) {
        fail(409,'Não foi possível utilizar esta conta.');
      }
      let link;
      let device;
      if (inviteDigest) {
        device = randomToken();
        link = await rpc(google?'redeem_student_google_invitation':'redeem_student_invitation',{
          code:inviteDigest, actor:user.id, browser:digest(device), ...(google || {}),
        },privileged);
        if (!isId(link)) fail(409,'Essa conta não pôde ser vinculada. Se ela já estiver em uso em outro cadastro, use outro e-mail.');
      } else {
        link = await rpc('student_account_access',{actor:user.id},privileged);
        if (!isId(link)) fail(401,invalid);
      }
      const open = await sessionCookies(request,response,link,device,user.id,tokens);
      accepted = true;
      return opensSheet ? open+'ficha/' : open;
    } finally {
      if (!accepted) await sessions.revoke({accessToken:tokens.access_token});
    }
  }

  function openSheet(response, destination, opensSheet, notice) {
    response.appendHeader('Set-Cookie',flowCookie(inviteName,'',0));
    const url=new URL(destination);
    const path=url.pathname+'?aviso='+notice;
    // A origem da ficha é estabelecida antes de usar os cookies Strict.
    return asset(response,'text/html','<!doctype html><html lang="pt-BR"><meta charset="utf-8">'+
      '<meta http-equiv="refresh" content="0;url='+path+'"><title>Conta confirmada</title>'+
      '<p>Conta confirmada. <a href="'+path+'">'+(opensSheet?'Abrir minha ficha':'Continuar')+'</a></p></html>');
  }

  async function googleCallback(request,response) {
    const saved=unwrap(request,googleName);
    const query=new URL(request.url,config.origin).searchParams;
    const inviteCookie=unwrap(request,inviteName);
    const page=saved?.invite || inviteCookie?'/conta/convite/':'/conta/';
    if (!config.studentGoogle || !saved || query.get('state')!==saved.state) {
      return redirect(response,page+'?retorno=google-erro');
    }
    response.appendHeader('Set-Cookie',flowCookie(googleName,'',0));
    if (query.get('error')==='access_denied') return redirect(response,page+'?retorno=google-cancelado');
    const code=query.get('code');
    if (query.has('error') || !code || code.length>2048) return redirect(response,page+'?retorno=google-erro');
    try {
      if (saved.invite) {
        if (!isToken(inviteCookie?.token) || digest(inviteCookie.token)!==saved.invite) {
          return redirect(response,page+'?retorno=google-erro');
        }
        const details=await invitation(saved.invite);
        if (details?.state!=='valid') return redirect(response,page);
      }
      const identity=await googleIdentity(config,saved,code);
      const email=emailValue(identity.email);
      if (!validEmail(email) || !await rpc('student_google_admission',{
        code:saved.invite,mailbox:email,subject:identity.subject,
      },privileged)) return redirect(response,page+'?retorno=google-conta');
      const tokens=await call('/auth/v1/token?grant_type=id_token',{
        method:'POST',body:{provider:'google',id_token:identity.idToken,access_token:identity.accessToken,nonce:saved.nonce},
      });
      const destination=await startSession(request,response,tokens,saved.invite,Boolean(saved.invite),
        {mailbox:email,subject:identity.subject});
      return openSheet(response,destination,Boolean(saved.invite),saved.invite?'google-cadastro':'login');
    } catch (error) {
      return redirect(response,page+'?retorno='+(error.status===409?'google-conta':'google-erro'));
    }
  }

  async function flow(request,response,path) {
    if (path==='/conta/google/retorno' && request.method==='GET') return googleCallback(request,response);
    if (path==='/conta/retorno' && request.method==='GET') {
      const saved = unwrap(request,flowName);
      const back = saved?.opensSheet || unwrap(request,inviteName) ? '/conta/convite/?retorno=erro' : '/conta/?retorno=erro';
      const code = new URL(request.url,config.origin).searchParams.get('code');
      if (!saved || !/^[\w-]{20,160}$/.test(code || '')) return redirect(response,back);
      try {
        const tokens = await call('/auth/v1/token?grant_type=pkce',{
          method:'POST',body:{auth_code:code,code_verifier:saved.verifier},
        });
        response.appendHeader('Set-Cookie',flowCookie(flowName,'',0));
        if (saved.mode==='recovery') {
          if (!tokens?.access_token || emailValue(tokens.user?.email)!==saved.email) {
            return redirect(response,'/conta/?retorno=erro');
          }
          response.appendHeader('Set-Cookie',flowCookie(recoveryName,
            wrap(recoveryName,{token:tokens.access_token},600),600,'Strict'));
          return redirect(response,unwrap(request,inviteName)?'/conta/?senha=1&convite=1':'/conta/?senha=1');
        }
        if (saved.email && emailValue(tokens.user?.email)!==saved.email) {
          if (tokens?.access_token) await sessions.revoke({accessToken:tokens.access_token});
          return redirect(response,back);
        }
        const destination=await startSession(request,response,tokens,saved.invite,saved.opensSheet===true);
        if (!saved.opensSheet) return redirect(response,destination);
        return openSheet(response,destination,true,'email');
      } catch (error) {
        return redirect(response,error.status===409 && saved.opensSheet ? '/conta/convite/?retorno=vinculo' : back);
      }
    }
    if (request.method!=='POST') fail(404,'Página indisponível.');
    const input = await body(request);
    const email = emailValue(input.email);
    const operation = path.slice('/conta/api/'.length);
    const savedInvite=operation==='convite' || input.invited===true ? unwrap(request,inviteName)?.token : null;
    const invite = Object.hasOwn(input,'invite') ? (isToken(input.invite)?input.invite:null) : savedInvite;
    if (operation==='atualizar-senha') {
      const saved = unwrap(request,recoveryName);
      if (!saved) fail(400,'Abra novamente o link de recuperação.');
      checkPassword(input);
      await call('/auth/v1/user',{method:'PUT',token:saved.token,body:{password:input.password}});
      await call('/auth/v1/logout?scope=global',{method:'POST',token:saved.token});
      response.setHeader('Set-Cookie',flowCookie(recoveryName,'',0,'Strict'));
      return json(response,200,{ok:true});
    }
    const oauth = operation==='google' || operation==='apple';
    if (!['entrar','cadastro','google','apple','recuperar','convite','reenviar'].includes(operation)) fail(404,'Página indisponível.');
    if ((operation==='google' && !config.studentGoogle) || (operation==='apple' && !config.studentApple)) {
      fail(404,'Este provedor ainda não foi configurado.');
    }
    const key = oauth || ['convite','reenviar'].includes(operation) ? (invite || operation) : email;
    if (!await acceptAttempt(request,'account:'+operation+':'+key)) fail(429,'Muitas tentativas. Aguarde e tente novamente.');
    const inviteDigest = invite ? digest(invite) : null;
    const details=inviteDigest && operation!=='recuperar' ? await invitation(inviteDigest) : null;
    const profile=details?.state==='valid';
    if (operation==='convite') {
      if (!profile) {
        response.appendHeader('Set-Cookie',flowCookie(inviteName,'',0));
        invitationReady(details);
      }
      response.appendHeader('Set-Cookie',flowCookie(inviteName,wrap(inviteName,{token:invite},flowSeconds),flowSeconds));
      return json(response,200,{name:details.name,expiresAt:details.expiresAt,brand:details.brand,
        hasLogo:Boolean(details.logo),providers:{google:config.studentGoogle,apple:config.studentApple},
        demo:config.development});
    }
    if (details || input.invited===true) invitationReady(details);
    if (operation==='entrar') {
      if (!validEmail(email) || typeof input.password!=='string' || !input.password || input.password.length>128) fail(401,invalid);
      try {
        const tokens = await call('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password:input.password}});
        const open=await startSession(request,response,tokens,inviteDigest,profile);
        if (profile) response.appendHeader('Set-Cookie',flowCookie(inviteName,'',0));
        return json(response,200,{open});
      } catch (error) {
        if (profile && error instanceof UpstreamError && error.code==='email_not_confirmed') {
          return json(response,403,{confirmation:true,message:'Confirme seu e-mail para continuar. Você pode pedir outro link.'});
        }
        if (authDenied(error)) fail(401,invalid);
        throw error;
      }
    }
    if (['cadastro','reenviar'].includes(operation) && !invite) fail(400,inviteError);
    if (operation==='cadastro') checkPassword(input);
    if (operation==='google') {
      if (invite && !profile) fail(404,inviteError);
      const {authorize,...google}=googleAuthorization(config);
      if (profile) response.appendHeader('Set-Cookie',flowCookie(inviteName,wrap(inviteName,{token:invite},flowSeconds),flowSeconds));
      response.appendHeader('Set-Cookie',flowCookie(googleName,wrap(googleName,{
        ...google,invite:inviteDigest,
      },600),600));
      return json(response,200,{authorize});
    }
    if ((!oauth || profile) && !validEmail(email)) fail(400,'Confira o endereço de e-mail.');
    if (invite && operation!=='recuperar') {
      if (profile) {
        const ready = await rpc('prepare_student_profile_invitation',{
          code:inviteDigest,mailbox:email,method:oauth?operation:'email',
        },privileged);
        if (!ready) fail(409,'Já existe uma tentativa iniciada para este convite. Continue com o mesmo e-mail ou aguarde até 30 minutos para usar outro.');
      } else {
        const mailbox = await rpc('prepare_student_invitation',{code:inviteDigest,allow_oauth:operation==='google'},privileged);
        if (!mailbox || (operation==='cadastro' && mailbox!==email) || operation==='apple') fail(400,inviteError);
      }
    }
    const verifier = randomToken(48);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const query = new URLSearchParams({redirect_to:callback});
    const recovery = operation==='recuperar';
    const savedFlow=()=>response.appendHeader('Set-Cookie',flowCookie(flowName,wrap(flowName,{
      mode:recovery?'recovery':'access', invite:recovery?null:inviteDigest, verifier, opensSheet:profile, ...(email?{email}:{}),
    },flowSeconds),flowSeconds));
    if (oauth) {
      savedFlow();
      for (const [key,value] of Object.entries({provider:operation,code_challenge:challenge,code_challenge_method:'s256'})) query.set(key,value);
      return json(response,200,{authorize:config.supabaseUrl+'/auth/v1/authorize?'+query});
    }
    const resend=operation==='reenviar';
    try {
      await call('/auth/v1/'+(recovery?'recover':resend?'resend':'signup')+'?'+query,{
        method:'POST',body:{email,code_challenge:challenge,code_challenge_method:'s256',
          ...(resend?{type:'signup'}:recovery?{}:{password:input.password,data:{training_signup:permit(invite)}})},
      });
      savedFlow();
      if (profile) response.appendHeader('Set-Cookie',flowCookie(inviteName,wrap(inviteName,{token:invite},flowSeconds),flowSeconds));
    } catch (error) {
      if (!recovery && error instanceof UpstreamError) {
        if (error.status===429) return json(response,200,{message:confirmationNotice});
        if (error.code==='weak_password') fail(503,'A configuração de senha está temporariamente indisponível. Fale com o treinador.');
        if (['email_exists','user_already_exists'].includes(error.code)) return json(response,200,{message:confirmationNotice});
        fail(503,'O serviço de cadastro está temporariamente indisponível. Tente novamente.');
      }
      if (!authDenied(error)) throw error;
    }
    return json(response,200,{message:recovery?recoveryNotice:confirmationNotice});
  }

  async function admin(request,response,path,actor) {
    if (path.startsWith('/api/admin/perfis/') && request.method==='GET') {
      const pupil = path.split('/').at(-1);
      if (!isId(pupil)) fail(404,'Aluno indisponível.');
      const result = await rpc('admin_student_profile',{actor,pupil},privileged);
      if (!result) fail(404,'Aluno indisponível.');
      return json(response,200,result);
    }
    if (request.method!=='POST') fail(404,'Página indisponível.');
    const input = await body(request);
    if (path==='/api/admin/perfis') {
      const label = typeof input.name==='string' ? input.name.trim().replace(/\s+/g,' ') : '';
      if (!label || label.length>80) fail(400,'Confira o nome do aluno.');
      const result = await rpc('register_student_profile',{actor,label,confirm_homonym:input.confirmHomonym===true},privileged);
      return json(response,result.status==='created'?201:409,
        result.status==='created'? result : {...result,message:'Já existe um cadastro com este nome. Confira o aluno antes de criar outro.'});
    }
    if (path==='/api/admin/convites') {
      if (!isId(input.student)) fail(400,'Selecione o cadastro do aluno.');
      const token = randomToken();
      const result = await rpc('issue_student_profile_invitation',{
        actor,pupil:input.student,until_at:validUntil(input.validThrough),code:digest(token),signup:digest(permit(token)),
      },privileged);
      const messages={
        unavailable:'Aluno indisponível.',linked:'Este aluno já possui conta vinculada.',
        sheet:'Publique uma ficha para este aluno antes de convidá-lo.',date:'Confira a validade do acompanhamento.',
        rate:'Muitos convites foram criados. Aguarde antes de tentar novamente.',
        existing:'Este aluno já tem um convite válido. Cancele-o antes de gerar outro.',
      };
      if (result.status!=='created') fail(result.status==='rate'?429:409,messages[result.status]);
      return json(response,201,{...result,link:config.origin+'/conta/convite/#convite='+token});
    }
    if (path==='/api/admin/convites/cancelar') {
      if (!isId(input.student) || !isId(input.id)) fail(400,'Confira o convite.');
      if (!await rpc('cancel_student_profile_invitation',{actor,pupil:input.student,invite_id:input.id},privileged)) {
        fail(409,'O convite já foi utilizado ou cancelado. Atualize a página.');
      }
      return json(response,200,{ok:true});
    }
    if (typeof input.approve!=='boolean' || !isId(input.id)) fail(400,'Confira a solicitação.');
    const browser = path==='/api/admin/solicitacoes/navegador';
    if (browser && !isId(input.link)) fail(400,'Confira a solicitação.');
    const ok = browser
      ? await rpc('decide_student_browser',{actor,link:input.link,request_id:input.id,approve:input.approve},privileged)
      : await rpc('decide_student_invitation',{actor,invite_id:input.id,approve:input.approve,
        valid_until:input.approve?validUntil(input.validThrough):null},privileged);
    if (!ok) fail(409,'Solicitação indisponível. Atualize a lista e tente novamente.');
    return json(response,200,{ok:true});
  }
  return {flow,admin,logo};
}
