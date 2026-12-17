import { notify } from './js/notifications.js';

const worker=navigator.serviceWorker;
const worksheet=/^\/aluno\/[0-9a-f-]{36}\/ficha\//.test(location.pathname);
const link=location.pathname.match(/^\/aluno\/[0-9a-f-]{36}\//)?.[0];
const noticeKey='training.offline.notice';
let expiration;
let timer;
let controlled=false;

function returnToAccess() {
  if(worksheet && link) location.replace(link);
}

function lease(expires) {
  clearTimeout(timer);
  if(!expires && expiration && Date.now()>=expiration) returnToAccess();
  expiration=expires;
  if(expires) timer=setTimeout(()=>{
    if(!navigator.onLine) returnToAccess();
    else check(true);
  },Math.max(0,expires-Date.now()+50));
}

function showNotice() {
  if(!worksheet) return;
  try {
    if(sessionStorage.getItem(noticeKey)!==link) return;
    sessionStorage.removeItem(noticeKey);
  } catch {return;}
  notify('Sua ficha foi atualizada!','info');
}

function check(force=false) {
  if(document.visibilityState==='hidden' && !force) return;
  worker?.controller?.postMessage({type:'offline-check',force});
  if(expiration && Date.now()>=expiration && !navigator.onLine) returnToAccess();
}

if(worker && window.isSecureContext && link) {
  worker.addEventListener('message',event=>{
    if(event.source!==worker.controller) return;
    if(event.data?.type==='offline-denied') returnToAccess();
    if(event.data?.type!=='offline-lease') return;
    lease(event.data.expires);
    if(worksheet && event.data.update) {
      try {sessionStorage.setItem(noticeKey,link);} catch {}
      location.reload();
    }
  });
  worker.addEventListener('controllerchange',()=>{controlled=true;check(true);});
  void worker.register('/aluno/worker.js',{scope:'/aluno/'}).then(()=>{
    controlled=Boolean(worker.controller);
    if(controlled) check(true);
  }).catch(()=>{});
  for(const event of ['online','pageshow']) window.addEventListener(event,()=>check(event==='online'));
  document.addEventListener('visibilitychange',()=>check());
  setInterval(()=>{if(controlled) check();},30000);
  showNotice();
}
