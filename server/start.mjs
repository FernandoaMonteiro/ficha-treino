import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { configuration } from './config.mjs';
import { createSupabase, UpstreamError } from './supabase.mjs';
import { createSessions, createRateLimit, digest, isToken, randomToken, SESSION_LIFETIME } from './session.mjs';
import { createDurableSessions } from './durable-session.mjs';

const root = new URL('../', import.meta.url);
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const idPattern = new RegExp('^'+uuid+'$');
const pupilRoute = new RegExp('^/aluno/('+uuid+')/(.*)$');
const staffRoute = new RegExp('^/api/admin/acessos/('+uuid+')$');
const assets = new Set([
  'admin/index.html','admin/recovery.html','admin/alunos.html','admin/styles.css','admin/admin.js',
  'admin/alunos.js','admin/recovery.js','admin/ui.js','admin/access.js','admin/supabase-2.120.0.js',
  'student/session.js',
]);
const approvedAssets = new Set(['styles.css','js/app.js','js/demo.js']);
const types = { html:'text/html', css:'text/css', js:'text/javascript' };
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
function getCookie(request, name) {
  for (const entry of (request.headers.cookie || '').split(';')) {
    const [key, value] = entry.trim().split('=');
    if (key === name && isToken(value)) return value;
  }
}
function validUntil(input) {
  const date = new Date(input);
  if (typeof input !== 'string' || !input.includes('T') || !Number.isFinite(+date) || +date <= Date.now()) {
    fail(400,'Informe uma validade no futuro.');
  }
  return date.toISOString();
}
function approvedModule(workout) {
  const profile = {
    trainer: workout?.brand?.trainerName || '',
    student: workout?.studentName || '',
    goal: workout?.goal || 'Treino em preparação',
  };
  const week = weekdays.map(([short, day], index) => {
    const record = workout?.days?.find(item => item.weekday === index + 1);
    return { short, day, group: record?.muscleGroup || (record?.isRest ? 'Descanso' : 'Sem treino'),
      exercises: (record?.exercises || []).map(item => ({
        name:item.name, sets:item.sets, rest:item.restSeconds,
        reps:item.repsMin === item.repsMax ? String(item.repsMin) : item.repsMin+'–'+item.repsMax,
      })),
    };
  });
  return 'export const profile = '+JSON.stringify(profile)+';\nexport const week = '+JSON.stringify(week)+';\n';
}

export function createTrainingServer(config) {
  const { call, rpc } = createSupabase(config);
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
    return { session:prefix+'session-'+link, device:prefix+'device-'+link };
  };
  const cookie = (name, value, maxAge) =>
    name+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(config.development?'':'; Secure');
  const learnerLink = link => config.origin+'/aluno/'+link+'/';
  const accessStatus = (link, user, device) => rpc('resolve_student_access',
    { access_id:link, verified_user_id:user, device_digest:digest(device) }, service);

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
    const expiresAt = validUntil(input.expiresAt);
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
      valid_until:input.operation === 'renew' ? validUntil(input.expiresAt) : null,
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
    return user?.id === session.userId ? session : null;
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
    if (request.method === 'POST' && path === 'api/entrar') return login(request,response,link);
    if (request.method === 'POST' && path === 'api/sair') {
      await sessions.logout(getCookie(request,keys.session),link,getCookie(request,keys.device));
      response.setHeader('Set-Cookie',cookie(keys.session,'',0));
      return json(response,200,{ok:true});
    }
    if (request.method !== 'GET') return fail(404,'Página indisponível.');
    if (path === '') return serve(response,'student/index.html');
    if (path.startsWith('ficha/') && approvedAssets.has(path.slice(6))) return serve(response,path.slice(6));
    if (!['api/sessao','ficha/','ficha/js/workouts.js'].includes(path)) return fail(404,'Página indisponível.');
    const session = await learnerSession(request,link);
    if (path === 'api/sessao') {
      return json(response,200,{active:Boolean(session && await accessStatus(link,session.userId,session.device))});
    }
    if (path === 'ficha/') {
      if (!session || !await accessStatus(link,session.userId,session.device)) {
        return response.writeHead(303,{Location:learnerLink(link)}).end();
      }
      return serve(response,'index.html');
    }
    if (!session) return fail(401,denied);
    const workout = await rpc('read_authorized_workout',{
      access_id:link, verified_user_id:session.userId, device_digest:digest(session.device),
    },service);
    if (!workout && !await accessStatus(link,session.userId,session.device)) return fail(401,denied);
    return asset(response,'text/javascript',approvedModule(workout));
  }

  return createServer(async (request,response) => {
    response.setHeader('Cache-Control','no-store');
    response.setHeader('Referrer-Policy','no-referrer');
    if (!config.development) response.setHeader('Strict-Transport-Security','max-age=31536000');
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self' "+
      config.supabaseUrl+"; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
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
      const learner = path.match(pupilRoute);
      if (learner) return await pupil(request,response,learner[1],learner[2]);
      if (path === '/api/admin/alunos' && request.method === 'POST') {
        const actor = await confirmedTrainer(request);
        return json(response,201,await provision(actor,await body(request)));
      }
      const managed = path.match(staffRoute);
      if (managed) {
        const actor = await confirmedTrainer(request);
        if (request.method === 'POST') return json(response,200,await manage(actor,managed[1],await body(request)));
        const summary = await rpc('student_access_summary',{actor_id:actor,access_id:managed[1]},service);
        if (!summary) return fail(404,'Acesso indisponível.');
        return json(response,200,{...summary,link:learnerLink(managed[1])});
      }
      if (request.method !== 'GET') return fail(404,'Página indisponível.');
      if (path === '/admin/config.js') {
        return asset(response,'text/javascript','export const supabaseConfig = Object.freeze('+
          JSON.stringify({url:config.supabaseUrl,publishableKey:config.publicKey,studentManagement:true})+');');
      }
      const file = path === '/admin/' ? 'admin/index.html' : path.slice(1);
      if (assets.has(file)) return await serve(response,file);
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
