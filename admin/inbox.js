const titles={
  student_created:'Aluno cadastrado',student_activated:'Conta ativada',student_removed:'Aluno removido',
  student_blocked:'Acesso bloqueado',student_unblocked:'Acesso desbloqueado',workout_published:'Ficha publicada',
  access_renewed:'Acompanhamento renovado',access_due:'Acompanhamento próximo do vencimento',
  access_expired:'Acompanhamento vencido',browser_request:'Solicitação de navegador',security:'Segurança',
};
const dateFormat=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'});

export function connectInbox(client) {
  const inbox=document.querySelector('#admin-inbox');
  const count=inbox.querySelector('output');
  const list=inbox.querySelector('ol');
  const feedback=inbox.querySelector('[role="status"]');
  const all=inbox.querySelector('button');
  const table=()=>client.from('admin_notifications');
  let page=0;
  const previous=inbox.querySelector('#inbox-previous');
  const next=inbox.querySelector('#inbox-next');
  const digest=inbox.querySelector('#digest-settings');
  const digestCategories=digest.querySelector('#digest-categories');
  const digestFeedback=digest.querySelector('[role="status"]');
  let digestOwner;
  let hasPreferences=false;
  let revision=0;
  const categoryInputs=Object.entries(titles).filter(([category])=>category!=='security').map(([category,title])=>{
    const label=document.createElement('label');
    label.className='remember-email';
    const input=document.createElement('input');
    input.type='checkbox';
    input.value=category;
    input.checked=true;
    label.append(input,title);
    digestCategories.append(label);
    return input;
  });

  async function loadDigest() {
    if(digestOwner) return;
    const current=revision;
    const {data:trainer,error}=await client.from('trainers').select('id').maybeSingle();
    if(error || !trainer) return;
    const response=await client.from('admin_digest_preferences').select('enabled,frequency,local_time,reminders,categories')
      .eq('trainer_id',trainer.id).maybeSingle();
    if(response.error || current!==revision) return;
    digestOwner=trainer.id;
    hasPreferences=Boolean(response.data);
    if(response.data) {
      const prefs=response.data;
      digest.elements.enabled.checked=prefs.enabled;
      digest.elements.frequency.value=prefs.frequency;
      digest.elements.localTime.value=prefs.local_time.slice(0,5);
      digest.elements.reminders.value=prefs.reminders.join(', ');
      for(const input of categoryInputs) input.checked=prefs.categories.includes(input.value);
    }
    digest.hidden=false;
  }

  digest.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=digest.querySelector('button');
    const values=digest.elements.reminders.value.split(',').map(value=>Number(value.trim()));
    if(values.length>10 || values.some(value=>!Number.isInteger(value) || value<1 || value>30)) {
      digestFeedback.textContent='Informe até 10 números de 1 a 30, separados por vírgulas.';
      digest.elements.reminders.focus();
      return;
    }
    button.disabled=true;
    try {
      const valuesToSave={enabled:digest.elements.enabled.checked,frequency:digest.elements.frequency.value,
        local_time:digest.elements.localTime.value,reminders:[...new Set(values)],
        categories:categoryInputs.filter(input=>input.checked).map(input=>input.value)};
      const prefs=client.from('admin_digest_preferences');
      const {error}=hasPreferences ? await prefs.update(valuesToSave).eq('trainer_id',digestOwner)
        : await prefs.insert({trainer_id:digestOwner,...valuesToSave});
      if(error) throw error;
      hasPreferences=true;
      digestFeedback.textContent='Preferências salvas.';
    } catch {
      digestFeedback.textContent='Não foi possível salvar as preferências.';
    } finally {
      button.disabled=false;
    }
  });

  async function refresh() {
    const current=revision;
    const unread=await table().select('id',{count:'exact',head:true}).is('read_at',null);
    if(current!==revision) return;
    if(unread.error) {
      feedback.textContent='Não foi possível consultar as notificações.';
      return;
    }
    count.textContent=String(unread.count ?? 0);
    all.disabled=!unread.count;
    if(!inbox.open) return;
    const start=page*20;
    const result=await table().select('id,category,student_id,student_name,occurred_at,read_at')
      .order('occurred_at',{ascending:false}).order('id',{ascending:false}).range(start,start+20);
    if(current!==revision) return;
    if(result.error) {
      feedback.textContent='Não foi possível consultar as notificações.';
      return;
    }
    list.replaceChildren(...result.data.slice(0,20).map(row=>{
      const item=document.createElement('li');
      const name=document.createElement('strong');
      name.textContent=titles[row.category] || 'Atividade';
      const summary=document.createElement('p');
      summary.textContent=[row.student_name,dateFormat.format(new Date(row.occurred_at))].filter(Boolean).join(' · ');
      item.append(name,summary);
      if(row.student_id && row.category!=='student_removed') {
        const link=document.createElement('a');
        link.href='./alunos.html?acesso='+encodeURIComponent(row.student_id);
        link.textContent='Abrir cadastro';
        item.append(link);
      }
      if(!row.read_at) {
        const read=document.createElement('button');
        read.type='button';
        read.textContent='Marcar como lida';
        read.addEventListener('click',()=>mark(row.id,read));
        item.append(read);
      }
      return item;
    }));
    previous.disabled=page===0;
    next.disabled=result.data.length<=20;
    feedback.textContent=result.data.length?'':'Nenhuma notificação nesta página.';
  }

  async function mark(id,button) {
    button.disabled=true;
    try {
      let query=table().update({read_at:new Date().toISOString()}).is('read_at',null);
      if(id) query=query.eq('id',id);
      const {error}=await query;
      if(error) throw error;
      await refresh();
      (id?inbox.querySelector('summary'):all).focus();
    } catch {
      feedback.textContent='Não foi possível marcar como lida.';
      button.disabled=false;
    }
  }
  inbox.addEventListener('toggle',()=>{
    if(inbox.open) {
      void refresh();
      void loadDigest();
    }
  });
  all.addEventListener('click',()=>mark(null,all));
  previous.addEventListener('click',()=>{page--;void refresh();});
  next.addEventListener('click',()=>{page++;void refresh();});
  return {refresh,reset() {
    revision++;
    digestOwner=undefined;
    hasPreferences=false;
    digest.hidden=true;
    digest.reset();
    digestFeedback.textContent='';
    for(const input of categoryInputs) input.checked=true;
    list.replaceChildren();
    feedback.textContent='';
    count.textContent='0';
    inbox.open=false;
    page=0;
  }};
}
