import { getActiveAdminSession } from './access.js';
import { handleSubmit } from './ui.js';
import { openModal } from '../js/modal.js';
import { notify } from '../js/notifications.js';

export async function studentRequest(client,path,payload) {
  const session=await getActiveAdminSession(client);
  if (!session) throw new Error('Entre novamente na área administrativa.');
  const response=await fetch('/api/admin/'+path,{
    method:payload?'POST':'GET',
    headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
    ...(payload?{body:JSON.stringify(payload)}:{}),
  });
  const result=await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message || 'Não foi possível concluir.'),{result});
  return result;
}

export const linkToWorkout = student => './painel.html?aluno='+encodeURIComponent(student);
const saoPaulo = {timeZone:'America/Sao_Paulo'};
export const dateText = value => value?new Date(value).toLocaleString('pt-BR',saoPaulo):'Sem registro';
export const validDate = expires => new Date(Date.parse(expires)-1).toLocaleDateString('sv-SE',saoPaulo);
export const todayDate = () => new Date().toLocaleDateString('sv-SE',saoPaulo);

export function invitationMessage(name,link) {
  const firstName=name.trim().split(/\s+/)[0];
  return 'Olá, '+firstName+'! 💪\n\nSua ficha de treino está pronta!\n\n'+
    'Acesse o link abaixo, crie sua conta e comece seus treinos.\n\n'+
    link+'\n\nBons treinos!\n\n*Isadora Gonçalves.*';
}

export function createInviteDialog(call, onGenerated=()=>{}) {
  const dialog=document.createElement('dialog');
  dialog.className='invitation-dialog';
  dialog.setAttribute('aria-labelledby','invite-title');
  dialog.innerHTML=`
    <h2 id="invite-title">Gerar convite</h2>
    <p id="invite-student"></p>
    <form id="invite-create" method="post">
      <label>Último dia do acompanhamento <input name="validThrough" type="date" required></label>
      <p>O convite vale por até 72 horas. A data acima vale até o fim do dia em São Paulo.</p>
      <button type="submit">Gerar convite</button>
    </form>
    <section id="invite-ready" hidden>
      <p id="invite-validity"></p>
      <button id="invite-share" type="button">Compartilhar convite</button>
      <button id="invite-copy" type="button">Copiar convite</button>
      <label id="invite-manual" hidden>Mensagem do convite <textarea readonly rows="10" autocomplete="off"></textarea></label>
    </section>
    <p id="invite-status" role="status" aria-live="polite"></p>
    <button id="invite-close" type="button">Fechar</button>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const form=find('#invite-create');
  const ready=find('#invite-ready');
  const share=find('#invite-share');
  const manual=find('#invite-manual');
  const input=manual.querySelector('textarea');
  const status=find('#invite-status');
  let pupil;
  let issued;
  let generation=0;

  function clear() {
    generation++;
    pupil=null;
    issued=null;
    input.value='';
    manual.hidden=true;
    ready.hidden=true;
    form.hidden=false;
    status.textContent='';
    form.reset();
  }
  handleSubmit(form,async values=>{
    const attempt=generation;
    status.textContent='Gerando convite...';
    try {
      const result=await call('convites',{student:pupil,validThrough:values.get('validThrough')});
      if (generation===attempt && dialog.open) {
        issued=result;
        form.hidden=true;
        ready.hidden=false;
        share.hidden=typeof navigator.share!=='function';
        find('#invite-validity').textContent='Acompanhamento até '+validDate(result.validUntil).split('-').reverse().join('/') +
          '. Convite disponível até '+dateText(result.expiresAt)+'.';
        status.textContent='Compartilhe o link por um canal privado.';
        notify('Convite gerado com sucesso!','success');
        find(share.hidden?'#invite-copy':'#invite-share').focus();
      }
      await onGenerated();
    } catch (error) {
      if (dialog.open && generation===attempt) status.textContent=error.message;
    }
  });
  share.addEventListener('click',async()=>{
    if (!issued || typeof navigator.share!=='function') return;
    const {name,link}=issued;
    const text=invitationMessage(name,link);
    try {
      await navigator.share({text});
    } catch (error) {
      if (error?.name!=='AbortError') status.textContent='O compartilhamento não abriu. Use Copiar convite.';
    }
  });
  find('#invite-copy').addEventListener('click',async()=>{
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(invitationMessage(issued.name,issued.link));
      notify('Convite copiado com sucesso!','success');
    } catch {
      manual.hidden=false;
      input.value=invitationMessage(issued.name,issued.link);
      input.focus();
      input.select();
      status.textContent='Copie a mensagem selecionada.';
    }
  });
  dialog.addEventListener('close',clear);
  dialog.addEventListener('cancel',event=>{
    if(form.getAttribute('aria-busy')==='true') event.preventDefault();
  });
  find('#invite-close').addEventListener('click',()=>{
    if(form.getAttribute('aria-busy')!=='true') dialog.close();
  });
  window.addEventListener('pagehide',()=>{ if(dialog.open) dialog.close(); clear(); });
  return (profile,opener)=>{
    clear();
    pupil=profile.id;
    find('#invite-student').textContent=profile.name;
    form.elements.validThrough.min=todayDate();
    openModal(dialog,opener);
  };
}
