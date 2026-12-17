/* A chave pública vem do servidor. O cache de ativos contém apenas arquivos públicos. */
const publicCache='ficha-publica-v12';
const publicFiles=['styles.css','theme.css','proposta.css','js/app.js','js/demo.js','js/proposta.js',
  'offline-client.js','access.html','access.css','session.js','js/appearance.js','js/modal.js','js/notifications.js','js/sheet.js'];
const textFiles=new Set(['ficha/','ficha/proposta/','ficha/js/workouts.js','ficha/marca.css','ficha/dados','ficha/proposta/dados']);
const pathPattern=/^\/aluno\/([0-9a-f-]{36})\/(.*)$/;
const mediaPattern=/^ficha\/midia\/[0-9a-f-]{36}\/[0-9a-f]{64}$/;
const day=86400000;
const heartbeat=300000;
const maxBytes=96*1024*1024;
const queue=new Map();
const lastRequest=new Map();
const encoder=new TextEncoder();
const decoder=new TextDecoder();
const key=crypto.subtle.importKey('jwk',OFFLINE_PUBLIC_KEY,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
const base='/aluno/';
const pupil=(id,path='')=>base+id+'/'+path;
const publicPath=file=>base+'publico/'+file;

self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(publicCache);
    await cache.addAll(publicFiles.map(publicPath));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const names=await caches.keys();
    await Promise.all(names.filter(name=>name.startsWith('ficha-publica-') && name!==publicCache).map(name=>caches.delete(name)));
    await self.clients.claim();
  })());
});

function database() {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('ficha-privada-v1',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('authorizations');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
async function store(mode, perform) {
  const db=await database();
  try {
    return await new Promise((resolve,reject)=>{
      const transaction=db.transaction('authorizations',mode);
      const request=perform(transaction.objectStore('authorizations'));
      transaction.oncomplete=()=>resolve(request.result);
      transaction.onerror=transaction.onabort=()=>reject(transaction.error);
    });
  } finally {db.close();}
}
const get=id=>store('readonly',items=>items.get(id));
const put=(id,entry)=>store('readwrite',items=>items.put(entry,id));
const clear=id=>store('readwrite',items=>items.delete(id));
const consume=(id,permit)=>store('readwrite',items=>{
  const request=items.get(id);
  let notice;
  request.onsuccess=()=>{
    const entry=request.result;
    if(entry?.permit!==permit) return;
    notice=entry.notice;
    items.put({...entry,lastClock:Math.max(entry.lastClock,Date.now()),notice:null},id);
  };
  return {get result(){return notice;}};
});
const bytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0));
const digest=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value))))]
  .map(byte=>byte.toString(16).padStart(2,'0')).join('');

async function verifyPermit(id,permit) {
  try {
    const [data,signature]=permit.split('.');
    const payload=bytes(data);
    if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},await key,bytes(signature),payload)) return null;
    const claims=JSON.parse(decoder.decode(payload));
    if(claims.link!==id || !/^[0-9a-f]{64}$/.test(claims.browser) ||
      !Number.isSafeInteger(claims.issued) || !Number.isSafeInteger(claims.exp) ||
      claims.exp<=Date.now() || claims.issued>Date.now()+5000 || claims.exp>claims.issued+day) return null;
    return claims;
  } catch {return null;}
}
async function authorized(id,entry) {
  const claims=entry?.permit && await verifyPermit(id,entry.permit);
  return claims && entry.browser===claims.browser && Date.now()+5000>=entry.lastClock &&
    claims.digest===await digest(entry.bundle) ? claims : null;
}
async function usable(id) {
  try {
    const entry=await get(id);
    if(!entry || entry.logout) return null;
    const claims=await authorized(id,entry);
    if(!claims) { await clear(id);return null; }
    return {entry,claims};
  } catch {return null;}
}

const safeHeaders={
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const respond=(body,type='text/html',status=200,extra={})=>new Response(body,{status,headers:{...safeHeaders,'Content-Type':type,...extra}});
const missing=()=>respond('Abra a ficha com internet para verificar seu acesso.','text/plain; charset=utf-8',503);
const redirect=url=>Response.redirect(new URL(url,self.location.origin),302);
const timeout=(url,options={})=>fetch(url,{...options,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
const definitive=status=>[401,403,404].includes(status);
async function notify(id,message) {
  for(const client of await self.clients.matchAll({includeUncontrolled:true,type:'window'})) {
    if(new URL(client.url).pathname.startsWith(pupil(id))) client.postMessage(message);
  }
}
async function report(id,permit,outcome) {
  try {
    return (await timeout(pupil(id,'api/offline/confirmar'),{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({permit,outcome}),
    })).ok;
  } catch {return false;}
}
function validBundle(bundle) {
  return bundle && Object.keys(bundle.files||{}).length===textFiles.size &&
    Object.entries(bundle.files).every(([path,value])=>textFiles.has(path) && typeof value==='string') &&
    Array.isArray(bundle.media) && bundle.media.length<=281 &&
    bundle.media.every(item=>mediaPattern.test(item.resource) && ['image/gif','image/png','video/mp4'].includes(item.type)) &&
    (!bundle.logo || bundle.media.some(item=>item.resource===bundle.logo && item.type==='image/png'));
}
async function validMedia(blob,type) {
  if(blob.type!==type || blob.size<8 || blob.size>10*1024*1024) return false;
  const signature=new Uint8Array(await blob.slice(0,12).arrayBuffer());
  const head=decoder.decode(signature);
  return type==='image/gif'?/^GIF8[79]a/.test(head):type==='video/mp4'?head.slice(4,8)==='ftyp':
    signature[0]===137 && head.slice(1,4)==='PNG';
}
async function synchronize(id) {
  const saved=await get(id).catch(()=>null);
  if(saved?.logout) {
    try {
      const response=await timeout(pupil(id,'api/sair'),{method:'POST',
        headers:{'Content-Type':'application/json','X-Training-Deferred':'1'},body:'{}'});
      if(response.ok || definitive(response.status)) await clear(id);
    } catch {}
    return;
  }
  const previous=await usable(id);
  let response;
  try {response=await timeout(pupil(id,'api/offline')+(previous?'?bundle='+previous.claims.digest:''));}
  catch {return;}
  if(definitive(response.status)) {
    await clear(id);
    if(previous) await notify(id,{type:'offline-denied'});
    return;
  }
  if(!response.ok) return;
  const {permit,bundle:offered}=await response.json();
  const claims=await verifyPermit(id,permit);
  if(!claims) return;
  const bundle=offered || previous?.entry.bundle;
  if(!validBundle(bundle) || await digest(bundle)!==claims.digest) return;
  const sameBrowser=previous?.claims.browser===claims.browser;
  const same= sameBrowser && previous.claims.version===claims.version;
  if(previous && !sameBrowser) await clear(id);
  const media={};
  let total=0;
  let transient=false;
  let failure;
  for(const item of bundle.media) {
    if(media[item.resource]) continue;
    const old=sameBrowser && Object.entries(previous.entry.media).find(([path])=>path.split('/').at(-1)===item.resource.split('/').at(-1));
    let blob=old && old[1];
    if(!blob) {
      try {
        const receipt=await timeout(pupil(id,item.resource));
        if(receipt.status===401 || receipt.status===403) {await clear(id);await notify(id,{type:'offline-denied'});return;}
        if(!receipt.ok) {
          failure='media';
          transient ||= receipt.status!==404;
          continue;
        }
        blob=await receipt.blob();
      } catch {failure='media';transient=true;continue;}
    }
    if(!await validMedia(blob,item.type)) {failure='media';transient=true;continue;}
    total+=blob.size;
    if(total>maxBytes) {failure='storage';transient=true;break;}
    media[item.resource]=blob;
  }
  if(transient && sameBrowser && !same) {await report(id,permit,failure);return;}
  const changed=Boolean(sameBrowser && previous.claims.content!==claims.content);
  try {
    await put(id,{permit,browser:claims.browser,bundle,media,lastClock:Date.now(),complete:!failure,
      confirmed:Boolean(same && previous.entry.confirmed && !failure),
      pendingNotice:changed?claims.version:sameBrowser?previous.entry.pendingNotice:null,
      notice:changed?null:sameBrowser?previous.entry.notice:null});
  } catch {await report(id,permit,'storage');return;}
  if(failure || !same || !previous.entry.complete || !previous.entry.confirmed) {
    const confirmed=await report(id,permit,failure || 'complete');
    if(confirmed && !failure) {
      const entry=await get(id);
      if(entry?.permit===permit) await put(id,{...entry,confirmed:true,
        notice:entry.pendingNotice || entry.notice,pendingNotice:null});
    }
  } else if(previous.entry.confirmed) {
    const entry=await get(id);
    if(entry?.permit===permit) await put(id,{...entry,confirmed:true});
  }
  return !failure;
}

function sync(id,force=false) {
  if(queue.has(id)) return queue.get(id);
  if(!force && Date.now()-(lastRequest.get(id)||0)<heartbeat) return Promise.resolve();
  lastRequest.set(id,Date.now());
  const work=synchronize(id).catch(()=>false).then(ok=>{
    if(!ok) lastRequest.set(id,Date.now()-heartbeat+30000);
  }).finally(()=>queue.delete(id));
  queue.set(id,work);
  return work;
}

async function logout(request,id) {
  await queue.get(id);
  await put(id,{logout:true}).catch(()=>{});
  try {
    const response=await fetch(request);
    if(response.ok || definitive(response.status)) await clear(id).catch(()=>{});
    return response;
  } catch {return respond('{"ok":true}','application/json');}
}

function mediaResponse(blob,range) {
  if(!range) return respond(blob,blob.type,200,{'Accept-Ranges':'bytes','Content-Length':String(blob.size)});
  const part=range.match(/^bytes=(\d*)-(\d*)$/);
  if(!part || (!part[1] && !part[2])) return respond(null,blob.type,416,{'Content-Range':'bytes */'+blob.size});
  const start=part[1]?Number(part[1]):Math.max(0,blob.size-Number(part[2]));
  const end=part[1] && part[2]?Math.min(blob.size-1,Number(part[2])):blob.size-1;
  if(start>end || start>=blob.size) return respond(null,blob.type,416,{'Content-Range':'bytes */'+blob.size});
  return respond(blob.slice(start,end+1,blob.type),blob.type,206,{
    'Accept-Ranges':'bytes','Content-Range':'bytes '+start+'-'+end+'/'+blob.size,'Content-Length':String(end-start+1),
  });
}

async function handle(request,id,path) {
  if(request.method==='POST' && path==='api/sair') return logout(request,id);
  if(request.method==='POST' && path==='api/entrar') {
    const response=await fetch(request);
    if(response.ok) {
      await queue.get(id);
      if((await get(id).catch(()=>null))?.logout) await clear(id).catch(()=>{});
      lastRequest.delete(id);
    }
    return response;
  }
  if(request.method!=='GET') return fetch(request);
  if(path==='api/sessao') {
    try {return await timeout(pupil(id,path));}
    catch {return respond(JSON.stringify({active:Boolean(await usable(id))}),'application/json');}
  }
  if(path==='') {
    try {
      const response=await timeout(pupil(id));
      if(response.headers.get('X-Training-Reentry')==='1') {
        await queue.get(id);
        if((await get(id).catch(()=>null))?.logout) await clear(id).catch(()=>{});
        lastRequest.delete(id);
      }
      return response;
    }
    catch {return (await caches.match(publicPath('access.html'),{cacheName:publicCache})) || missing();}
  }
  const file=path.replace(/^ficha\/(?:proposta\/)?/,'');
  if(path.startsWith('ficha/') && publicFiles.includes(file)) {
    const cached=await caches.match(publicPath(file),{cacheName:publicCache});
    // Mantenha a URL da ficha como base dos imports relativos.
    return cached ? new Response(cached.body,{status:cached.status,headers:cached.headers}) : fetch(request);
  }
  if(textFiles.has(path) || path==='ficha/marca.png' || mediaPattern.test(path.replace('ficha/proposta/','ficha/'))) {
    const entry=await usable(id);
    if(entry) {
      if(textFiles.has(path)) {
        const type=path.endsWith('/')?'text/html':path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'application/json';
        return respond(entry.entry.bundle.files[path],type+'; charset=utf-8');
      }
      const resource=path==='ficha/marca.png'?entry.entry.bundle.logo:path.replace('ficha/proposta/','ficha/');
      if(entry.entry.media[resource]) return mediaResponse(entry.entry.media[resource],request.headers.get('Range'));
    }
    if((await get(id).catch(()=>null))?.logout) {
      return respond('Acesso indisponível.','text/plain',401);
    }
    try {return await fetch(request);} catch {return missing();}
  }
  return fetch(request);
}

self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(url.origin!==self.location.origin) return;
  const match=url.pathname.match(pathPattern);
  if(match) event.respondWith(handle(event.request,match[1],match[2]).catch(missing));
  else if(event.request.method==='GET' && publicFiles.some(file=>url.pathname===publicPath(file))) {
    event.respondWith(caches.match(publicPath(url.pathname.slice('/aluno/publico/'.length)),{cacheName:publicCache})
      .then(response=>response || fetch(event.request)));
  }
  else if(url.pathname===base && event.request.mode==='navigate') {
    event.respondWith((async()=>{
      const entries=await store('readonly',items=>items.getAllKeys()).catch(()=>[]);
      let newest;
      for(const id of entries) {
        const candidate=await usable(id);
        if(candidate && (!newest || candidate.claims.issued>newest.issued)) newest=candidate.claims;
      }
      if(newest) return redirect(pupil(newest.link,'ficha/'));
      try {return await fetch(event.request);} catch {return missing();}
    })());
  }
});

self.addEventListener('message',event=>{
  if(event.data?.type!=='offline-check' || !event.source?.url) return;
  const source=new URL(event.source.url);
  const match=source.pathname.match(pathPattern);
  if(source.origin!==self.location.origin || !match) return;
  event.waitUntil((async()=>{
    const id=match[1];
    await sync(id,Boolean(event.data.force));
    const valid=await usable(id);
    if(!valid) {
      event.source.postMessage({type:'offline-lease',expires:null});
      return;
    }
    const {entry,claims}=valid;
    const notice=match[2].startsWith('ficha/')?await consume(id,entry.permit):null;
    event.source.postMessage({type:'offline-lease',expires:claims.exp,update:notice});
  })().catch(()=>{}));
});
