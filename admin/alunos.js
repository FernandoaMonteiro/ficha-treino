import { supabaseConfig } from './config.js';
import { createAuthClient, getActiveAdminSession, getAdminAccess, watchAdminActivity } from './access.js';
import { handleSubmit, selectStudents, showStatus } from './ui.js';
import { applyBrandTheme } from './theme.js';
import { confirmAction } from '../js/modal.js';
import { createInviteDialog, dateText, linkToWorkout, studentRequest, todayDate, validDate } from './student-requests.js';

const find=selector=>document.querySelector(selector);
const lookup=find('#lookup');
const picker=find('#invite-picker');
const accessPanel=find('#access');
const manage=find('#manage');
const legacyApproval=find('#approve-legacy');
const content=find('#management');
const accountMode=supabaseConfig.studentAccounts;
const providerNames={email:'E-mail',google:'Google',apple:'Apple'};
const accountStates={unlinked:'Sem conta',invited:'Convidado',active:'Ativo',expired:'Expirado',blocked:'Bloqueado',
  pending:'Pendente (convite antigo)',refused:'Recusado'};

function definitions(fields) {
  return fields.flatMap(([label,value])=>{
    const term=document.createElement('dt');
    term.textContent=label;
    const description=document.createElement('dd');
    description.textContent=value;
    return [term,description];
  });
}

function clearReceipt() {
  find('#receipt').textContent='';
  find('#legacy-receipt').hidden=true;
}

function showReceipt(data) {
  find('#receipt').textContent=[data.link,data.password && 'Senha: '+data.password,
    data.activation && 'Código de autorização: '+data.activation].filter(Boolean).join('\n');
  find('#legacy-receipt').hidden=false;
}

function showSynchronization(data) {
  const details=find('#offline-details');
  details.hidden=!data;
  if (!data) return;
  details.querySelector('dl').replaceChildren(...definitions([
    ['Ficha publicada',data.published?dateText(data.publishedAt):'Sem ficha publicada'],
    ['Última comunicação',dateText(data.communicatedAt)],
    ['Última sincronização',dateText(data.synchronizedAt)],
    ['Autorização offline até',dateText(data.expiresAt)],
    ['Atualização pendente',data.pending?'Sim':'Não'],
    ['Falha comunicada',({media:'Não sincronizou uma demonstração',storage:'Espaço indisponível'})[data.failure] || 'Nenhuma'],
  ]));
}

function renewalFields() {
  const renew=manage.elements.operation.value==='renew';
  find('#renewal-date').hidden=!renew;
  manage.elements.validThrough.required=renew;
  if(renew) manage.elements.validThrough.min=todayDate();
}

async function start() {
  if (!supabaseConfig.studentManagement) throw new Error('A operação requer o servidor da ficha.');
  const client=createAuthClient(supabaseConfig);
  if ((await getAdminAccess(client)).state!=='authorized') throw new Error('Acesso administrativo indisponível.');
  void client.from('brand_settings').select('light_palette,dark_palette').maybeSingle()
    .then(({data})=>{if(data) applyBrandTheme(data);});
  const call=(path,payload)=>studentRequest(client,path,payload);
  let people=[];
  let current;
  let lookupVersion=0;
  const openDialog=createInviteDialog(call,async()=>{
    const selected=lookup.elements.student.value;
    if(selected) await loadProfile(selected);
  });

  async function loadStudents(selected=lookup.elements.student.value) {
    const {data,error}=await client.from('students').select('id,first_name,student_access(id)')
      .is('archived_at',null).order('first_name');
    if(error) throw error;
    people=data;
    find('#students-empty').hidden=people.length>0;
    lookup.hidden=people.length===0;
    picker.querySelector('button').disabled=people.length===0;
    const counts=new Map();
    for(const row of people) {
      const name=row.first_name.toLocaleLowerCase('pt-BR');
      counts.set(name,(counts.get(name) || 0)+1);
    }
    const labels=people.map(row=>counts.get(row.first_name.toLocaleLowerCase('pt-BR'))>1
      ? {...row,first_name:row.first_name+' · cadastro '+row.id.slice(0,8)} : row);
    selectStudents(lookup.elements.student,labels,selected);
    selectStudents(picker.elements.student,labels,picker.elements.student.value);
  }

  function controls(profile) {
    const {access,state,browserRequest,invite}=profile;
    const actions=[];
    if (access && !['pending','refused'].includes(state)) {
      actions.push(['renew','Renovar validade']);
      actions.push(state==='blocked'?['unblock','Desbloquear']:['block','Bloquear']);
      if (access.browserAuthorized) actions.push(['revoke','Revogar navegador']);
      if (profile.legacy && !browserRequest) actions.push(['replace','Emitir código para acesso antigo']);
    }
    manage.elements.operation.replaceChildren(...actions.map(([value,label])=>new Option(label,value)));
    manage.hidden=!actions.length;
    manage.elements.validThrough.value=access?.expiresAt?validDate(access.expiresAt):'';
    renewalFields();
    const workout=find('#workout-link');
    workout.hidden=!accountMode;
    workout.href=linkToWorkout(profile.id);
    find('#generate-invite').hidden=!accountMode || profile.linked || !profile.published || Boolean(invite);
    find('#cancel-invite').hidden=!invite;
    find('#browser-request').hidden=!browserRequest || state!=='active';
    find('#browser-expiry').textContent=browserRequest?'Pedido disponível até '+dateText(browserRequest.expiresAt)+'.':'';
    find('#legacy-pending').hidden=!profile.legacyPending;
    legacyApproval.elements.validThrough.min=todayDate();
  }

  async function loadProfile(id) {
    const version=++lookupVersion;
    current=null;
    accessPanel.hidden=true;
    const person=people.find(row=>row.id===id);
    if (!person) return;
    let profile;
    if (accountMode) {
      profile=await call('perfis/'+id);
    } else {
      const id=person.student_access?.id || person.student_access?.[0]?.id;
      if (!id) throw new Error('Este aluno ainda não tem acesso.');
      const access=await call('acessos/'+id);
      profile={id:person.id,name:person.first_name,legacy:true,linked:true,access,
        state:access.blocked?'blocked':Date.parse(access.expiresAt)<=Date.now()?'expired':'active'};
    }
    const summary=profile.access?.id?await call('acessos/'+profile.access.id):null;
    if (version!==lookupVersion) return;
    const values=[
      ['Nome',profile.name],['Situação da conta',accountStates[profile.state]],
      ['Ficha',accountMode?(profile.published?'Publicada':'Sem ficha publicada'):'Consulte o montador'],
      ['Validade do acompanhamento',profile.access && !['pending','refused'].includes(profile.state)
        ? validDate(profile.access.expiresAt).split('-').reverse().join('/') : 'Sem acompanhamento ativo'],
      ['Navegador',profile.access?.browserAuthorized?'Autorizado':'Sem navegador autorizado'],
    ];
    if(profile.email) values.push(['E-mail',profile.email]);
    if(profile.providers?.length) values.push(['Autenticação',profile.providers.map(provider=>providerNames[provider] || provider).join(', ')]);
    if(profile.lastSignIn) values.push(['Último acesso registrado',dateText(profile.lastSignIn)]);
    if(profile.invite) {
      values.push(['Convite disponível até',dateText(profile.invite.expiresAt)]);
      values.push(['Acompanhamento planejado até',validDate(profile.invite.validUntil).split('-').reverse().join('/')]);
    }
    find('#summary').replaceChildren(...definitions(values));
    controls(profile);
    showSynchronization(summary?.synchronization);
    current=profile;
    accessPanel.hidden=false;
  }

  const run=async action=>{
    try { await action(); } catch (error) {showStatus(error.message,'error');}
  };
  async function invite(profile) {
    if (!profile.published) throw new Error('Use Gerar ficha e publique o treino antes de convidar.');
    if (profile.linked) throw new Error('Este aluno já possui conta.');
    if (profile.invite) throw new Error('Este aluno já tem um convite válido. Cancele-o em Gerenciar acesso existente se precisar gerar outro.');
    openDialog(profile);
  }
  handleSubmit(picker,values=>run(async()=>{
    const id=values.get('student');
    lookup.elements.student.value=id;
    await loadProfile(id);
    if(current?.id===id) await invite(current);
  }));
  const registration=find('#registration');
  const nameField=registration.elements.name;
  const nameError=find('#student-name-error');
  nameField.addEventListener('input',()=>{
    nameError.hidden=true;
    nameField.removeAttribute('aria-invalid');
    nameField.removeAttribute('aria-describedby');
  });
  handleSubmit(registration,values=>run(async()=>{
    const name=String(values.get('name') || '').trim();
    if (!name) {
      nameError.textContent='Informe o nome do aluno.';
      nameError.hidden=false;
      nameField.setAttribute('aria-invalid','true');
      nameField.setAttribute('aria-describedby','student-name-error');
      nameField.focus();
      return;
    }
    let result;
    try { result=await call('perfis',{name}); }
    catch(error) {
      if(error.result?.status!=='homonym') throw error;
      if(!await confirmAction('Já existe um aluno com este nome. Criar um cadastro separado para outra pessoa?',nameField)) return;
      result=await call('perfis',{name,confirmHomonym:true});
    }
    registration.reset();
    await loadStudents(result.id);
    picker.elements.student.value=result.id;
    await loadProfile(result.id);
    showStatus('Aluno criado com sucesso!','success');
  }));
  handleSubmit(find('#legacy'),values=>run(async()=>{
    const info=await call('alunos',Object.fromEntries(values));
    await loadStudents();
    const selected=people.find(row=>(row.student_access?.id || row.student_access?.[0]?.id)===info.id)?.id;
    lookup.elements.student.value=selected || '';
    await loadProfile(selected);
    showReceipt(info);
    showStatus('Acesso criado.');
  }));
  handleSubmit(lookup,values=>run(async()=>{
    clearReceipt();
    await loadProfile(values.get('student'));
    showStatus('');
  }));
  lookup.elements.student.addEventListener('change',()=>{
    clearReceipt();
    void run(async()=>{ await loadProfile(lookup.elements.student.value); showStatus(''); });
  });
  find('#generate-invite').addEventListener('click',()=>{if(current) void run(()=>invite(current));});
  find('#cancel-invite').addEventListener('click',event=>run(async()=>{
    const profile=current;
    const button=event.currentTarget;
    if (!profile?.invite || !await confirmAction('Cancelar este convite? O link deixará de funcionar.',button)) return;
    button.disabled=true;
    try {
      await call('convites/cancelar',{student:profile.id,id:profile.invite.id});
      if (current?.id===profile.id) await loadProfile(profile.id);
      showStatus('Convite cancelado com sucesso!','success');
    } finally {button.disabled=false;}
  }));
  for (const [selector,approve] of [['#approve-browser',true],['#refuse-browser',false]]) {
    find(selector).addEventListener('click',event=>run(async()=>{
      const profile=current;
      const button=event.currentTarget;
      if (!profile?.browserRequest || (approve && !await confirmAction('Autorizar o novo navegador e revogar o anterior?',button))) return;
      button.disabled=true;
      try {
        await call('solicitacoes/navegador',{id:profile.browserRequest.id,link:profile.access.id,approve});
        if (current?.id===profile.id) await loadProfile(profile.id);
        showStatus(approve?'Navegador autorizado com sucesso!':'Pedido recusado.',approve?'success':'info');
      } finally {button.disabled=false;}
    }));
  }
  async function legacyDecision(approve,validThrough) {
    const profile=current;
    if (!profile?.legacyPending) return;
    await call('solicitacoes/decidir',{id:profile.legacyPending,approve,validThrough});
    if (current?.id===profile.id) await loadProfile(profile.id);
    showStatus(approve?'Acesso antigo aprovado.':'Solicitação antiga recusada.');
  }
  handleSubmit(legacyApproval,values=>run(()=>legacyDecision(true,values.get('validThrough'))));
  find('#refuse-legacy').addEventListener('click',()=>{void run(()=>legacyDecision(false));});
  manage.elements.operation.addEventListener('change',renewalFields);
  handleSubmit(manage,values=>run(async()=>{
    const profile=current;
    if (!profile?.access) return;
    clearReceipt();
    const operation=values.get('operation');
    if (['block','revoke','replace'].includes(operation) && !await confirmAction('Confirmar a alteração deste acesso?',manage.elements.operation)) return;
    const data=await call('acessos/'+profile.access.id,{operation,revision:profile.access.revision,
      ...(operation==='renew'?{validThrough:values.get('validThrough')}:{})});
    if(current?.id===profile.id) {
      await loadProfile(profile.id);
      if(data.activation) showReceipt(data);
    }
    const messages={renew:'Acesso renovado com sucesso!',block:'Acesso bloqueado com sucesso!',unblock:'Acesso desbloqueado com sucesso!'};
    showStatus(messages[operation] || 'Acesso atualizado.','success');
  }));
  find('#clear-receipt').addEventListener('click',clearReceipt);
  window.addEventListener('pagehide',clearReceipt);
  function lock() {
    clearReceipt();
    current=null;
    lookupVersion++;
    const dialog=document.querySelector('.invitation-dialog[open]');
    dialog?.close();
    content.hidden=true;
    showStatus('Sua sessão terminou. Entre novamente na área administrativa.');
  }
  watchAdminActivity(()=>{lock();void getActiveAdminSession(client).catch(()=>{});});
  client.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT') lock();});
  await loadStudents();
  if(accountMode) {
    find('#invite-card').hidden=false;
    find('#registration-card').hidden=false;
  } else find('#legacy-card').hidden=false;
  content.hidden=false;
  showStatus('');
  const preselected=new URLSearchParams(location.search).get('acesso');
  const person=people.find(row=>row.id===preselected ||
    (row.student_access?.id || row.student_access?.[0]?.id)===preselected);
  if(person) {
    lookup.elements.student.value=person.id;
    await loadProfile(person.id);
  }
}
start().catch(error=>showStatus(error.message));
