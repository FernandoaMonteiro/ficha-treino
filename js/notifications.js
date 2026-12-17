const icons = {success:'✓',error:'×',warning:'!',info:'i'};
const names = {success:'Sucesso',error:'Erro',warning:'Atenção',info:'Informação'};
const active = new Map();
let tray;

export function notify(message, type = 'info') {
  if (!message) return;
  const key=type+':'+message;
  if (active.has(key)) return;
  const dialog=[...document.querySelectorAll('dialog:modal:not([data-modal-covered])')].at(-1);
  tray ??= Object.assign(document.createElement('div'),{className:'notification-tray'});
  const parent=dialog || document.body;
  if (tray.parentNode!==parent) {
    parent.append(tray);
    dialog?.addEventListener('close',()=>{if(tray.parentNode===dialog) document.body.append(tray);},{once:true});
  }
  if (active.size>=3) {
    const transient=[...active.values()].find(item=>item.type==='success' || item.type==='info');
    if (!transient && (type==='success' || type==='info')) return;
    (transient || active.values().next().value).dismiss();
  }
  const card=document.createElement('div');
  card.className='notification';
  card.dataset.type=type;
  const text=document.createElement('span');
  text.setAttribute('role',type==='error'?'alert':'status');
  const label=document.createElement('span');
  label.className='notification-type';
  label.textContent=names[type]+'. ';
  const icon=document.createElement('span');
  icon.className='notification-icon';
  icon.setAttribute('aria-hidden','true');
  icon.textContent=icons[type];
  const close=document.createElement('button');
  close.type='button';
  close.textContent='×';
  close.setAttribute('aria-label','Fechar notificação');
  let timer;
  function dismiss() {
    clearTimeout(timer);
    card.remove();
    active.delete(key);
  }
  function autoClose() {
    clearTimeout(timer);
    if (type==='success') timer=setTimeout(dismiss,4000);
  }
  close.addEventListener('click',dismiss);
  card.addEventListener('focusin',()=>clearTimeout(timer));
  card.addEventListener('focusout',autoClose);
  card.addEventListener('pointerenter',()=>clearTimeout(timer));
  card.addEventListener('pointerleave',autoClose);
  active.set(key,{type,dismiss});
  card.append(icon,text,close);
  tray.append(card);
  requestAnimationFrame(()=>text.append(label,document.createTextNode(message)));
  autoClose();
}

export function showAccountNotice() {
  const url=new URL(location.href);
  const notice=url.searchParams.get('aviso');
  if (notice==='email') {
    notify('Conta criada com sucesso! E-mail confirmado com sucesso!','success');
  } else if (notice==='google-cadastro') {
    notify('Cadastro concluído com sucesso!','success');
  } else if (notice==='login') notify('Login realizado com sucesso!','success');
  else return;
  url.searchParams.delete('aviso');
  history.replaceState(null,'',url);
}
