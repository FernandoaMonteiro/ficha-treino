import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { configuration } from './config.mjs';
import { accessExpiry } from './validity.mjs';
import { createSupabase, UpstreamError } from './supabase.mjs';
import { createSessions, createRateLimit, digest, isToken, randomToken, SESSION_LIFETIME } from './session.mjs';
import { createDurableSessions } from './durable-session.mjs';
import { offlineSigner, offlineVersion, bundleDigest, offlineExpiry } from './offline.mjs';
import { authSessionId, studentAccounts } from './student-accounts.mjs';

const root = new URL('../', import.meta.url);
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const idPattern = new RegExp('^'+uuid+'$');
const pupilRoute = new RegExp('^/aluno/('+uuid+')/(.*)$');
const staffRoute = new RegExp('^/api/admin/acessos/('+uuid+')$');
const staffMediaRoute = new RegExp('^/api/admin/midia/('+uuid+')/('+uuid+')\.(gif|mp4|png)$');
const assets = new Set([
  'admin/index.html','admin/recovery.html','admin/alunos.html','admin/styles.css','admin/admin.js',
  'admin/alunos.js','admin/student-requests.js','admin/recovery.js','admin/ui.js','admin/access.js','admin/supabase-2.120.0.js',
  'student/session.js','student/offline-client.js','admin/theme.js','theme.css','js/appearance.js','js/modal.js',
  'js/student-password.js','js/notifications.js',
  'admin/inbox.js','admin/install.js','admin/worker.js',
  'student/pwa-192.png','student/pwa-512.png',
]);
const editorAssets = new Set(['admin/painel.html','admin/painel.js','admin/ajuda.js',
  'admin/biblioteca.html','admin/biblioteca.js','admin/marca.html','admin/marca.js','admin/exercise-media.js']);
const editorPreviewAssets = new Map([
  ['/admin/vista/styles.css','styles.css'],['/admin/vista/proposta.css','student/proposta.css'],
  ['/admin/vista/js/proposta.js','student/proposta.js'],
  ['/admin/vista/js/appearance.js','js/appearance.js'],
  ['/admin/vista/js/demo.js','js/demo.js'],['/admin/vista/js/modal.js','js/modal.js'],
  ['/admin/vista/js/notifications.js','js/notifications.js'],
  ['/admin/vista/js/sheet.js','js/sheet.js'],
  ['/admin/vista/theme.css','theme.css'],
]);
const previewAssets = new Map([
  ['ficha/proposta/styles.css','styles.css'], ['ficha/proposta/proposta.css','student/proposta.css'],
  ['ficha/proposta/js/proposta.js','student/proposta.js'],
  ['ficha/proposta/js/appearance.js','js/appearance.js'],
  ['ficha/proposta/js/demo.js','js/demo.js'],['ficha/proposta/js/modal.js','js/modal.js'],
  ['ficha/proposta/js/notifications.js','js/notifications.js'],
  ['ficha/proposta/js/sheet.js','js/sheet.js'],
  ['ficha/proposta/theme.css','theme.css'],
]);
const previewMedia = new RegExp('^ficha/proposta/midia/('+uuid+')/([a-f0-9]{64})$');
const previewMime = {gif:'image/gif',mp4:'video/mp4',png:'image/png'};
const approvedAssets = new Set(['styles.css','theme.css','js/app.js','js/demo.js','js/appearance.js','js/modal.js','js/notifications.js','js/sheet.js']);
const publicShell = new Map([
  ['styles.css','styles.css'],['theme.css','theme.css'],['proposta.css','student/proposta.css'],
  ['js/app.js','js/app.js'],['js/demo.js','js/demo.js'],['js/proposta.js','student/proposta.js'],
  ['js/appearance.js','js/appearance.js'],['js/modal.js','js/modal.js'],['js/notifications.js','js/notifications.js'],
  ['js/sheet.js','js/sheet.js'],
  ['offline-client.js','student/offline-client.js'],
  ['access.css','admin/styles.css'],['session.js','student/session.js'],
]);
const types = { html:'text/html', css:'text/css', js:'text/javascript',json:'application/json' };
const weekdays = [
  ['Seg','Segunda-feira'],['Ter','Terça-feira'],['Qua','Quarta-feira'],['Qui','Quinta-feira'],
  ['Sex','Sexta-feira'],['Sáb','Sábado'],['Dom','Domingo'],
];
const denied = 'Não foi possível acessar a ficha. Confira os dados ou fale com o treinador.';
const service = { privileged:true };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new HttpError(status, message); }
function json(response, status, contents) {
  response.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' })
    .end(JSON.stringify(contents));
}
function asset(response, type, contents) {
  response.writeHead(200, { 'Content-Type':type+'; charset=utf-8' }).end(contents);
}
async function serve(response, path) {
  asset(response, types[path.split('.').at(-1)], await readFile(new URL(path,root)));
}
async function body(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') fail(415,'Formato inválido.');
  if (Number(request.headers['content-length']) > 8192) fail(413,'Dados muito grandes.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) fail(413,'Dados muito grandes.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  return fail(400,'Dados inválidos.');
}
function getCookie(request, name, pattern) {
  for (const entry of (request.headers.cookie || '').split(';')) {
    const [key, value] = entry.trim().split('=');
    if (key === name && (pattern ? pattern.test(value || '') : isToken(value))) return value;
  }
}
function validUntil(input) {
  const expiry=accessExpiry(input);
  if(!expiry) fail(400,'Informe uma data de validade de hoje em diante.');
  return expiry;
}
function approvedModule(workout, includeMedia) {
  const mediaDays=workout && includeMedia ? previewWorkout(workout).data.days : [];
  const profile = {
    trainer: workout?.brand?.trainerName || '',
    student: workout?.studentName || '',
    goal: workout?.goal || 'Treino em preparação',
  };
  const week = weekdays.map(([short, day], index) => {
    const record = workout?.days?.find(item => item.weekday === index + 1);
    const media=mediaDays.find(item=>item.weekday===index+1);
    return { short, day, group: record?.muscleGroup || (record?.isRest ? 'Descanso' : 'Sem treino'),
      exercises: (record?.exercises || []).map((item,position) => ({
        name:item.name, sets:item.sets, rest:item.restSeconds,
        observations:item.observations,
        executionInstructions:Object.hasOwn(item,'executionInstructions')?item.executionInstructions:item.instructions,
        reps:item.repsMin === item.repsMax ? String(item.repsMin) : item.repsMin+'–'+item.repsMax,
        demonstrations:media?.exercises[position]?.demonstrations.map(({src,format,title,description})=>({
          src,type:format,title,description,
        })),
      })),
    };
  });
  return 'export const profile = '+JSON.stringify(profile)+';\nexport const week = '+JSON.stringify(week)+';\n';
}

function brandedCss(brand) {
  const tokens={background:'bg',card:'card',accent:'accent',text:'text',muted:'muted',onAccent:'on-accent',outline:'outline'};
  const declarations=palette=>Object.entries(tokens).flatMap(([key,token])=>
    /^#[a-f0-9]{6}$/i.test(palette?.[key] || '') ? ['--'+token+':'+palette[key]] : []).join(';');
  const light=declarations(brand?.lightPalette);
  const dark=declarations(brand?.darkPalette);
  return ':root,:root[data-theme="dark"]{'+dark+'}:root[data-theme="light"]{'+light+'}'+
    '@media(prefers-color-scheme:light){:root[data-theme="auto"],:root:not([data-theme]){'+light+'}}'+
    '.brand-icon img{width:100%;height:100%;object-fit:contain;border-radius:inherit}';
}

function brandedHtml(html, brand) {
  const escape=value=>value.replace(/[&<>"']/g,character=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
  })[character]);
  let result=html.replace('</head>','  <link rel="stylesheet" href="./marca.css">\n</head>');
  if(brand.name) result=result.replace('<h1>TRAINING</h1>',()=>'<h1>'+escape(brand.name)+'</h1>');
  if(brand.subtitle) result=result.replace('<p>Personal Trainer</p>',()=>'<p>'+escape(brand.subtitle)+'</p>');
  if(brand.logoPath) result=result.replace(/(<span class="brand-icon"[^>]*>)<svg.+?<\/svg>/,
    '$1<img src="./marca.png" width="36" height="36" alt="">');
  return result;
}

function previewWorkout(workout) {
  const references=new Map();
  function register(path,format) {
    const [owner,name,extra]=(path || '').split('/');
    if (extra!==undefined || owner!==workout.trainerId || !previewMime[format] ||
        !name?.endsWith('.'+format) || !idPattern.test(name.slice(0,-format.length-1))) return null;
    const slot=digest(path).slice(2);
    references.set(slot,{path,format});
    return './midia/'+workout.workoutId+'/'+slot;
  }
  const brand=workout.brand && {
    ...workout.brand, logoPath:register(workout.brand.logoPath,'png'),
  };
  const days=workout.days.map(day=>({...day,exercises:day.exercises.map(item=>{
    const {demoPath,demoFormat,demonstrations,...prescription}=item;
    return {...prescription,demonstrations:(demonstrations || []).flatMap(({path,format,title,description})=>{
      const src=register(path,format);
      return src ? [{src,format,title,description}] : [];
    })};
  })}));
  return {references,data:{studentName:workout.studentName,goal:workout.goal,brand,days}};
}

export function createTrainingServer(config) {
  const { call, rpc } = createSupabase(config);
  const offline=config.offline?offlineSigner(config.sessionKey):null;
  const sessions = config.sessionKey ? createDurableSessions(call, rpc, config.sessionKey) : createSessions(call);
  const localLimit = createRateLimit();
  const rateKey = value => '\\x' + createHmac('sha256', config.sessionKey).update(value).digest('hex');
  function acceptAttempt(request, link) {
    let ip = request.socket.remoteAddress;
    const forwarded = config.renderProxy ? request.headers['cf-connecting-ip'] :
      config.koyebProxy ? request.headers['x-forwarded-for']?.split(',').at(-1)?.trim() : undefined;
    if (typeof forwarded === 'string' && isIP(forwarded)) ip = forwarded;
    if (!config.sessionKey) return localLimit(ip, link);
    return rpc('reserve_student_login', { ip_key: rateKey('ip:'+ip), link_key: rateKey('link:'+link) }, service);
  }
  const names = link => {
    const prefix = config.development ? 'training-' : '__Host-training-';
    return { session:prefix+'session-'+link, device:prefix+'device-'+link, reentry:prefix+'reentry-'+link };
  };
  const cookie = (name, value, maxAge) =>
    name+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(config.development?'':'; Secure');
  const learnerLink = link => config.origin+'/aluno/'+link+'/';
  const accessStatus = (link, user, device) => rpc('resolve_student_access',
    { access_id:link, verified_user_id:user, device_digest:digest(device) }, service);
  const accounts = config.studentAccounts ? studentAccounts(config,{call,rpc,sessions,acceptAttempt,body,json,fail,
    validUntil,isId:value=>typeof value==='string' && idPattern.test(value),getCookie,sessionCookies,asset}) : null;

  async function sessionCookies(request,response,link,chosenDevice,userId,tokens) {
    const keys = names(link);
    const device = chosenDevice || getCookie(request,keys.device) || randomToken();
    if (chosenDevice) response.appendHeader('Set-Cookie',cookie(keys.device,device,31536000));
    const session = await sessions.create(link,device,userId,tokens);
    if (!session) fail(503,'Acesso temporariamente indisponível.');
    response.appendHeader('Set-Cookie',[
      cookie(keys.session,session,SESSION_LIFETIME/1000),
      ...(!chosenDevice ? [cookie(keys.device,device,31536000)] : []),
      cookie(keys.reentry,session,90),
    ]);
    return learnerLink(link);
  }

  async function confirmedTrainer(request) {
    const auth = request.headers.authorization || '';
    if (!/^Bearer eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(auth)) fail(401,'Sessão inválida.');
    const token = auth.slice(7);
    const user = await call('/auth/v1/user',{token}).catch(error => {
      if (error instanceof UpstreamError && [401,403].includes(error.status)) fail(401,'Sessão inválida.');
      throw error;
    });
    if (!idPattern.test(user?.id || '') || await rpc('admin_access_status',{}, {token}) !== 'authorized') {
      fail(403,'Acesso administrativo indisponível.');
    }
    return user.id;
  }

  async function provision(actor, input) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!name || name.length > 80 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fail(400,'Confira o nome e o e-mail.');
    }
    const expiresAt = validUntil(input.validThrough);
    const password = randomToken()+'!Aa1';
    const activation = randomToken();
    const user = await call('/auth/v1/admin/users',{
      ...service, method:'POST', body:{email,password,email_confirm:true},
    });
    if (!idPattern.test(user?.id || '')) throw new Error('Conta não confirmada');
    try {
      const link = await rpc('provision_student_access',{
        actor_id:actor, new_user_id:user.id, student_name:name, valid_until:expiresAt,
        claim_digest:digest(activation),
      },service);
      return { id:link, link:learnerLink(link), name, password, activation, expiresAt, revision:0, blocked:false, browserAuthorized:false };
    } catch (error) {
      // Uma resposta perdida pode ter vindo depois do commit. Apague só se a ausência for confirmada.
      const profiles = await call('/rest/v1/students?select=id&auth_user_id=eq.'+user.id+'&limit=1',service)
        .catch(() => null);
      const rejected = error instanceof UpstreamError && [400,401,403,404,409,422].includes(error.status);
      if (rejected && Array.isArray(profiles) && profiles.length === 0) {
        await call('/auth/v1/admin/users/'+user.id,{...service,method:'DELETE'}).catch(() => {});
      }
      throw error;
    }
  }

  async function manage(actor, link, input) {
    if (!Number.isSafeInteger(input.revision) || input.revision < 0 ||
      !['renew','block','unblock','revoke','replace'].includes(input.operation)) {
      fail(400,'Operação inválida.');
    }
    const activation = input.operation === 'replace' ? randomToken() : null;
    const summary = await rpc('manage_student_access',{
      actor_id:actor, access_id:link, expected_revision:input.revision, operation:input.operation,
      valid_until:input.operation === 'renew' ? validUntil(input.validThrough) : null,
      claim_digest:activation ? digest(activation) : null,
    },service);
    return { ...summary, link:learnerLink(link), ...(activation ? {activation} : {}) };
  }

  async function learnerSession(request,link) {
    const keys = names(link);
    const device = getCookie(request,keys.device);
    const session = await sessions.get(getCookie(request,keys.session),link,device);
    if (!session) return null;
    let user;
    try {
      user = await call('/auth/v1/user',{token:session.accessToken});
    } catch (error) {
      if (error instanceof UpstreamError && [401,403].includes(error.status)) return null;
      throw error;
    }
    if (user?.id !== session.userId) return null;
    if (accounts) {
      const sid = authSessionId(session.accessToken);
      if (typeof sid!=='string' || !idPattern.test(sid) ||
        !await rpc('student_auth_session_live',{actor:session.userId,auth_session:sid},service)) return null;
    }
    return session;
  }

  async function login(request,response,link) {
    if (!await acceptAttempt(request,link)) fail(429,'Muitas tentativas. Aguarde e tente novamente.');
    const started = Date.now();
    const input = await body(request);
    const keys = names(link);
    let device = getCookie(request,keys.device);
    let tokens;
    let accepted = false;
    try {
      if (typeof input.password !== 'string' || input.password.length < 1 || input.password.length > 128) {
        return fail(401,denied);
      }
      const id = await rpc('student_login_target',{access_id:link},service);
      if (!idPattern.test(id || '')) return fail(401,denied);
      const user = await call('/auth/v1/admin/users/'+id,service);
      if (!user?.email || user.id !== id) return fail(401,denied);
      tokens = await call('/auth/v1/token?grant_type=password',{
        method:'POST', body:{email:user.email,password:input.password},
      });
      if (tokens.user?.id !== id || !tokens.access_token || !tokens.refresh_token) return fail(401,denied);
      if (!device || !await accessStatus(link,id,device)) {
        if (!isToken(input.activation)) return fail(401,denied);
        device = randomToken();
        const claimed = await rpc('claim_student_device',{
          access_id:link,verified_user_id:id,claim_digest:digest(input.activation),browser_digest:digest(device),
        },service);
        if (!claimed) return fail(401,denied);
      }
      const session = await sessions.create(link,device,id,tokens).catch(error => {
        response.setHeader('Set-Cookie',cookie(keys.device,device,31536000));
        throw error;
      });
      if (!session) {
        response.setHeader('Set-Cookie',cookie(keys.device,device,31536000));
        return fail(503,'Acesso temporariamente indisponível.');
      }
      accepted = true;
      response.setHeader('Set-Cookie',[cookie(keys.session,session,SESSION_LIFETIME/1000),cookie(keys.device,device,31536000)]);
      return json(response,200,{open:learnerLink(link)+'ficha/'});
    } catch (error) {
      if (error instanceof UpstreamError && [400,401,403,404].includes(error.status)) return fail(401,denied);
      throw error;
    } finally {
      if (!accepted) {
        if (tokens?.access_token) void sessions.revoke({accessToken:tokens.access_token});
        await delay(Math.max(0,450-(Date.now()-started)));
      }
    }
  }

  async function pupil(request,response,link,path) {
    const keys = names(link);
    const sessionId = getCookie(request,keys.session);
    const newAccountSession = accounts && sessionId && sessionId===getCookie(request,keys.reentry);
    if (request.method === 'POST' && path === 'api/entrar') {
      if (accounts && (await rpc('student_account_state',{link},service))?.managed) fail(401,denied);
      return login(request,response,link);
    }
    if (accounts && request.method==='POST' && path==='api/solicitar-navegador') {
      const session = await learnerSession(request,link);
      if (!session) fail(401,denied);
      await body(request);
      if (!await rpc('request_student_browser',{link,actor:session.userId,browser:digest(session.device)},service)) {
        fail(409,'Já existe uma solicitação em análise ou o acesso está indisponível.');
      }
      return json(response,200,{ok:true});
    }
    if (request.method === 'POST' && path === 'api/sair') {
      if (newAccountSession && request.headers['x-training-deferred']==='1') return json(response,200,{ok:true});
      await sessions.logout(sessionId,link,getCookie(request,keys.device));
      response.setHeader('Set-Cookie',[cookie(keys.session,'',0),cookie(keys.reentry,'',0)]);
      return json(response,200,{ok:true});
    }
    if(offline && ((request.method==='GET' && path==='api/offline') ||
      (request.method==='POST' && path==='api/offline/confirmar'))) {
      return synchronize(request,response,link,path);
    }
    if (request.method !== 'GET') return fail(404,'Página indisponível.');
    if (path === '') {
      if (newAccountSession) response.setHeader('X-Training-Reentry','1');
      if(!offline) return serve(response,'student/index.html');
      return asset(response,'text/html',withOffline(await readFile(new URL('student/index.html',root),'utf8')));
    }
    if (path.startsWith('ficha/') && approvedAssets.has(path.slice(6))) return serve(response,path.slice(6));
    if ((config.development || offline) && path.startsWith('ficha/proposta/')) {
      return preview(request,response,link,path);
    }
    if((config.development || offline) && path.startsWith('ficha/midia/')) {
      return preview(request,response,link,'ficha/proposta/'+path.slice('ficha/'.length));
    }
    if(offline && ['ficha/proposta.css','ficha/js/proposta.js'].includes(path)) return serve(response,publicShell.get(path.slice(6)));
    if(offline && path==='ficha/dados') return preview(request,response,link,'ficha/proposta/dados');
    const brandAsset=(config.development || offline) && ['ficha/marca.css','ficha/marca.png'].includes(path);
    if (!brandAsset && !['api/sessao','ficha/','ficha/js/workouts.js'].includes(path)) return fail(404,'Página indisponível.');
    const session = await learnerSession(request,link);
    if (path === 'api/sessao') {
      const active=Boolean(session && await accessStatus(link,session.userId,session.device));
      const state=accounts ? await rpc('student_account_state',{link,
        ...(session?{actor:session.userId,browser:digest(session.device)}:{})},service) : null;
      return json(response,200,{active,...(accounts?{account:true,...state}:{})});
    }
    if (path === 'ficha/') {
      if (!session || !await accessStatus(link,session.userId,session.device)) {
        return response.writeHead(303,{Location:learnerLink(link)}).end();
      }
      if(config.development || offline) {
        const workout=await readWorkout(link,session);
        if(offline) return asset(response,'text/html',await workoutHtml(workout));
        if(workout?.brand) {
          const html=await readFile(new URL('index.html',root),'utf8');
          return asset(response,'text/html',brandedHtml(html,workout.brand));
        }
      }
      return serve(response,'index.html');
    }
    if (!session) return fail(401,denied);
    const workout = await readWorkout(link,session);
    if (!workout && !await accessStatus(link,session.userId,session.device)) fail(401,denied);
    if(brandAsset) {
      if(path.endsWith('.css')) return asset(response,'text/css',brandedCss(workout?.brand));
      const logo=workout && previewWorkout(workout).data.brand?.logoPath;
      if(!logo) return fail(404,'Logotipo indisponível.');
      return preview(request,response,link,'ficha/proposta/'+logo.slice(2));
    }
    return asset(response,'text/javascript',approvedModule(workout,config.development || Boolean(offline)));
  }

  function withOffline(html) {
    return html.replace('</head>','  <link rel="manifest" href="/aluno/manifest.webmanifest">\n'+
      '  <script type="module" src="/aluno/publico/offline-client.js"></script>\n</head>');
  }

  async function workoutHtml(workout, proposal=false) {
    let html=await readFile(new URL('index.html',root),'utf8');
    if(proposal || workout?.days.some(day=>day.exercises.some(item=>item.groupKey))) {
      html=html.replace('./js/app.js','./js/proposta.js')
        .replace('</head>','  <link rel="stylesheet" href="./proposta.css">\n</head>');
    } else if(workout?.brand) html=brandedHtml(html,workout.brand);
    return withOffline(html);
  }

  async function synchronize(request,response,link,path) {
    const session=await learnerSession(request,link);
    if(!session) fail(401,denied);
    const browser=digest(session.device);
    const args={access_key:link,learner:session.userId,browser};
    const context=await rpc('student_offline_context',args,service);
    if(!context) fail(401,denied);
    const workout=await readWorkout(link,session);
    if(!workout) {
      if(!await accessStatus(link,session.userId,session.device)) fail(401,denied);
      fail(404,'Ficha em preparação.');
    }
    const revision=Number(context.revision);
    const {version,content}=offlineVersion(workout);
    const record=(claims,outcome)=>rpc('record_student_offline',{
      ...args,revision,workout_key:workout.workoutId,version,until_at:new Date(claims.exp).toISOString(),outcome,
    },service);
    if(path.endsWith('/confirmar')) {
      const input=await body(request);
      const claims=offline.read(input.permit);
      if(!claims || claims.link!==link || claims.browser!==digest(session.device).slice(2) ||
        claims.revision!==revision || claims.version!==version || claims.workout!==workout.workoutId ||
        !Number.isSafeInteger(claims.exp) || claims.exp<=Date.now() ||
        !['complete','media','storage'].includes(input.outcome)) fail(409,'A ficha mudou.');
      if(!await record(claims,input.outcome)) fail(409,'A ficha mudou.');
      return json(response,200,{ok:true});
    }
    const sheet=previewWorkout(workout);
    const grouped=workout.days.some(day=>day.exercises.some(item=>item.groupKey));
    const files={
      'ficha/':await workoutHtml(workout),
      'ficha/proposta/':await workoutHtml(workout,true),
      'ficha/js/workouts.js':approvedModule(workout,true),
      'ficha/marca.css':brandedCss(workout.brand),
      'ficha/dados':JSON.stringify(sheet.data),
      'ficha/proposta/dados':JSON.stringify(sheet.data),
    };
    const media=[...sheet.references].map(([slot,ref])=>({
      resource:'ficha/midia/'+workout.workoutId+'/'+slot,type:previewMime[ref.format],
    }));
    const bundle={files,media,logo:sheet.data.brand?.logoPath?.replace('./','ficha/') || null,grouped};
    const now=Date.now();
    const claims={link,browser:browser.slice(2),revision,version,content,workout:workout.workoutId,
      issued:now,exp:offlineExpiry(context.expiresAt,now),digest:bundleDigest(bundle)};
    if(claims.exp<=now || !await record(claims,'issued')) fail(409,'A ficha mudou.');
    const previous=new URL(request.url,config.origin).searchParams;
    const current=previous.has('bundle') ? previous.get('bundle')===claims.digest : previous.get('version')===version;
    return json(response,200,{permit:offline.issue(claims),...(current?{}:{bundle})});
  }

  function readWorkout(link,session) {
    return rpc('read_authorized_workout',{
      access_id:link, verified_user_id:session.userId, device_digest:digest(session.device),
    },service);
  }

  async function preview(request,response,link,path) {
    if (previewAssets.has(path)) return serve(response,previewAssets.get(path));
    const session=await learnerSession(request,link);
    if (!session) return fail(401,denied);
    const workout=await readWorkout(link,session);
    if (!workout) return fail(404,'Ficha indisponível.');
    if (path==='ficha/proposta/') {
      if(offline) return asset(response,'text/html',await workoutHtml(workout,true));
      const original=await readFile(new URL('index.html',root),'utf8');
      return asset(response,'text/html',original.replace('./js/app.js','./js/proposta.js')
        .replace('</head>','  <link rel="stylesheet" href="./proposta.css">\n</head>'));
    }
    if (path==='ficha/proposta/dados') return json(response,200,previewWorkout(workout).data);
    const media=path.match(previewMedia);
    const ref=media && media[1]===workout.workoutId && previewWorkout(workout).references.get(media[2]);
    if (!ref) return fail(404,'Demonstração indisponível.');
    const range=request.headers.range;
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return fail(416,'Intervalo inválido.');
    const key=config.serviceKey;
    const upstream=await fetch(config.supabaseUrl+'/storage/v1/object/authenticated/training-media/'+ref.path,{
      headers:{apikey:key,...(key.startsWith('eyJ')?{Authorization:'Bearer '+key}:{}),...(range?{Range:range}:{})},
      redirect:'error',signal:AbortSignal.timeout(12000),
    });
    if (![200,206].includes(upstream.status) || !upstream.body) {
      await upstream.body?.cancel();
      return fail(upstream.status===416?416:404,'Demonstração indisponível.');
    }
    const headers={'Content-Type':previewMime[ref.format]};
    for(const name of ['content-range','accept-ranges','content-length']) {
      if(name==='content-length' && upstream.headers.has('content-encoding')) continue;
      if(upstream.headers.has(name)) headers[name]=upstream.headers.get(name);
    }
    response.writeHead(upstream.status,headers);
    await pipeline(Readable.fromWeb(upstream.body),response).catch(()=>response.destroy());
  }

  return createServer(async (request,response) => {
    response.setHeader('Cache-Control','no-store');
    response.setHeader('Referrer-Policy','no-referrer');
    if (!config.development) response.setHeader('Strict-Transport-Security','max-age=31536000');
    response.setHeader('X-Content-Type-Options','nosniff');
    const resource=request.url?.split('?')[0];
    const editor=config.trainingEditor && resource==='/admin/painel.html';
    const editorPreview=config.trainingEditor && resource==='/admin/vista/';
    const editorMedia=editor || editorPreview ||
      config.trainingEditor && ['/admin/biblioteca.html','/admin/marca.html'].includes(resource) ? ' blob:' : '';
    const videoMedia=resource?.startsWith('/aluno/')?' blob:':editorMedia;
    response.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src data: 'self'"+editorMedia+"; media-src 'self'"+videoMedia+"; connect-src 'self' "+
      config.supabaseUrl+"; base-uri 'none'; form-action 'none'; frame-ancestors "+
      (editorPreview?"'self'":"'none'")+(editor?"; frame-src 'self'":'')+
      ((offline || resource?.startsWith('/admin/'))?"; worker-src 'self'; manifest-src 'self'":''));
    try {
      if (request.method === 'GET' && request.url === '/healthz') {
        return json(response,200,{ok:true});
      }
      if (request.headers.host !== config.host || !request.url?.startsWith('/') || request.url.startsWith('//')) {
        fail(400,'Origem inválida.');
      }
      if (request.method !== 'GET' && (request.method !== 'POST' || request.headers.origin !== config.origin)) {
        fail(403,'Origem inválida.');
      }
      const path = new URL(request.url,config.origin).pathname;
      if (request.method==='GET' && ['/', '/admin', '/conta'].includes(path)) {
        const destination=path==='/'?(accounts?'/conta/':'/admin/'):path+'/';
        response.writeHead(308,{Location:destination+new URL(request.url,config.origin).search}).end();
        return;
      }
      const invitation=['/convite','/convite/','/conta/convite/'].includes(path);
      if (accounts && (path.startsWith('/conta/') || invitation)) {
        if ((path==='/conta/' || invitation) && request.method==='GET') {
          let html=await readFile(new URL('student/account.html',root),'utf8');
          const flags=[
            ...(invitation?['data-invitation']:[]),
            ...(config.studentGoogle?['data-google']:[]),
            ...(config.studentApple?['data-apple']:[]),
          ];
          if (flags.length) html=html.replace('<body>','<body '+flags.join(' ')+'>');
          return asset(response,'text/html',html);
        }
        if (path==='/conta/account.js' && request.method==='GET') return serve(response,'student/account.js');
        if (path==='/conta/account.css' && request.method==='GET') return serve(response,'student/account.css');
        if (path==='/conta/marca.png' && request.method==='GET') {
          const logo=await accounts.logo(request);
          if (!logo) fail(404,'Logotipo indisponível.');
          const key=config.serviceKey;
          const upstream=await fetch(config.supabaseUrl+'/storage/v1/object/authenticated/training-media/'+logo,{
            headers:{apikey:key,...(key.startsWith('eyJ')?{Authorization:'Bearer '+key}:{})},
            redirect:'error',signal:AbortSignal.timeout(8000),
          });
          if (!upstream.ok || !upstream.body || upstream.headers.get('content-type')?.split(';')[0]!=='image/png') {
            await upstream.body?.cancel();
            fail(404,'Logotipo indisponível.');
          }
          response.writeHead(200,{'Content-Type':'image/png'});
          return await pipeline(Readable.fromWeb(upstream.body),response).catch(()=>response.destroy());
        }
        if (path==='/conta/retorno' || path==='/conta/google/retorno' || path.startsWith('/conta/api/')) {
          return await accounts.flow(request,response,path);
        }
      }
      if(offline && request.method==='GET') {
        if(path==='/aluno/worker.js') {
          const worker=await readFile(new URL('student/offline-worker.js',root),'utf8');
          return asset(response,'text/javascript','const OFFLINE_PUBLIC_KEY='+JSON.stringify(offline.publicKey)+';\n'+worker);
        }
        if(path==='/aluno/manifest.webmanifest') {
          response.writeHead(200,{'Content-Type':'application/manifest+json'}).end(JSON.stringify({
            id:'/aluno/',scope:'/aluno/',start_url:'/aluno/',name:'Ficha Interativa',short_name:'Minha ficha',
            display:'standalone',lang:'pt-BR',background_color:'#101318',theme_color:'#101318',
            icons:[192,512].map(size=>({src:'/student/pwa-'+size+'.png',sizes:size+'x'+size,type:'image/png',purpose:'any'})),
          }));
          return;
        }
        if(path==='/aluno/') return asset(response,'text/html',withOffline(await readFile(new URL('student/offline-start.html',root),'utf8')));
        if(path==='/aluno/publico/access.html') {
          const html=await readFile(new URL('student/index.html',root),'utf8');
          return asset(response,'text/html',withOffline(html.replace('/admin/styles.css','/aluno/publico/access.css')
            .replace('/student/session.js','/aluno/publico/session.js').replace('/admin/theme.js','/aluno/publico/js/appearance.js')));
        }
        if(path.startsWith('/aluno/publico/') && publicShell.has(path.slice('/aluno/publico/'.length))) {
          const file=publicShell.get(path.slice('/aluno/publico/'.length));
          if(path.endsWith('/access.css')) {
            return asset(response,'text/css',(await readFile(new URL(file,root),'utf8')).replace('../theme.css','./theme.css'));
          }
          return serve(response,file);
        }
      }
      const learner = path.match(pupilRoute);
      if (learner) return await pupil(request,response,learner[1],learner[2]);
      const staffMedia=path.match(staffMediaRoute);
      if (staffMedia && request.method==='GET' && config.trainingEditor) {
        await confirmedTrainer(request);
        const [,,file,format]=staffMedia;
        const token=request.headers.authorization.slice(7);
        const trainers=await call('/rest/v1/trainers?select=id',{token});
        const owner=staffMedia[1];
        if (!trainers.some(trainer=>trainer.id===owner)) fail(404,'Demonstração indisponível.');
        const key=config.serviceKey;
        const upstream=await fetch(config.supabaseUrl+'/storage/v1/object/authenticated/training-media/'+owner+'/'+file+'.'+format,{
          headers:{apikey:key,...(key.startsWith('eyJ')?{Authorization:'Bearer '+key}:{})},
          redirect:'error',signal:AbortSignal.timeout(12000),
        });
        if (!upstream.ok || !upstream.body || upstream.headers.get('content-type')?.split(';')[0]!==previewMime[format]) {
          fail(404,'Demonstração indisponível.');
        }
        response.writeHead(200,{'Content-Type':previewMime[format]});
        await pipeline(Readable.fromWeb(upstream.body),response).catch(()=>response.destroy());
        return;
      }
      if (path === '/api/admin/alunos' && request.method === 'POST') {
        if (accounts) fail(404,'Crie um convite para cadastrar o aluno.');
        const actor = await confirmedTrainer(request);
        return json(response,201,await provision(actor,await body(request)));
      }
      if (accounts && (path.startsWith('/api/admin/perfis/') || ['/api/admin/perfis','/api/admin/convites',
        '/api/admin/convites/cancelar','/api/admin/solicitacoes/decidir','/api/admin/solicitacoes/navegador'].includes(path))) {
        return await accounts.admin(request,response,path,await confirmedTrainer(request));
      }
      const managed = path.match(staffRoute);
      if (managed) {
        const actor = await confirmedTrainer(request);
        const summary = request.method==='POST'
          ? await manage(actor,managed[1],await body(request))
          : await rpc('student_access_summary',{actor_id:actor,access_id:managed[1]},service);
        if (!summary) return fail(404,'Acesso indisponível.');
        const synchronization=offline?await rpc('student_offline_summary',{actor_id:actor,access_key:managed[1]},service):null;
        const account=accounts ? await rpc('student_account_state',{link:managed[1]},service) : null;
        return json(response,200,{...summary,link:learnerLink(managed[1]),synchronization,...account});
      }
      if (request.method !== 'GET') return fail(404,'Página indisponível.');
      if (editorPreview) {
        const html=await readFile(new URL('index.html',root),'utf8');
        return asset(response,'text/html',html.replace('<body>','<body data-editor-preview>')
          .replace('./js/app.js','./js/proposta.js')
          .replace('</head>','  <link rel="stylesheet" href="./proposta.css">\n</head>'));
      }
      if (config.trainingEditor && editorPreviewAssets.has(path)) return serve(response,editorPreviewAssets.get(path));
      if (path === '/admin/config.js') {
        return asset(response,'text/javascript','export const supabaseConfig = Object.freeze('+
          JSON.stringify({url:config.supabaseUrl,publishableKey:config.publicKey,studentManagement:true,
            trainingEditor:config.trainingEditor,studentAccounts:config.studentAccounts,adminGoogle:config.adminGoogle})+');');
      }
      const file = path === '/admin/' ? 'admin/index.html' : path.slice(1);
      if(file==='admin/manifest.webmanifest') {
        return asset(response,'application/manifest+json',await readFile(new URL(file,root),'utf8'));
      }
      if(/^student\/pwa-(192|512)\.png$/.test(file)) {
        response.writeHead(200,{'Content-Type':'image/png'}).end(await readFile(new URL(file,root)));
        return;
      }
      if (config.origin === 'http://127.0.0.1:8020' &&
          config.supabaseUrl === 'http://127.0.0.1:55321' &&
          ['admin/index.html','admin/recovery.html'].includes(file)) {
        const html = await readFile(new URL(file,root),'utf8');
        return asset(response,'text/html',html.replace('http://127.0.0.1:54321;',config.supabaseUrl+';'));
      }
      if (assets.has(file) || (config.trainingEditor && editorAssets.has(file))) return await serve(response,file);
      return fail(404,'Página indisponível.');
    } catch (error) {
      if (error instanceof HttpError) return json(response,error.status,{message:error.message});
      if (error instanceof UpstreamError) {
        if (error.code === '40001') return json(response,409,{message:'O acesso mudou. Atualize e tente novamente.'});
        if (error.code === '42501') return json(response,403,{message:'Operação indisponível.'});
        if ([400,409,422].includes(error.status)) return json(response,400,{message:'Não foi possível concluir a operação.'});
      }
      return json(response,502,{message:'Serviço indisponível. Tente novamente.'});
    }
  });
}

const settings = configuration();
createTrainingServer(settings).listen(settings.port,settings.bind,() => console.log('Servidor da ficha em '+settings.origin));
