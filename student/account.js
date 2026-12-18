import { applyBrandTheme } from '../admin/theme.js';
import { notify } from '../js/notifications.js';
import { validStudentPassword, passwordLengthMessage, passwordMismatchMessage } from '../js/student-password.js';

const find = id => document.getElementById(id);
const status = find('status');
const credentials = find('credentials');
const password = credentials.elements.password;
const confirmation = credentials.elements.confirmation;
const emailField = credentials.elements.email;
const onboarding = document.body.hasAttribute('data-invitation');
const knownGoogle=document.body.hasAttribute('data-google');
const params = new URLSearchParams(location.search);
const welcome = find('welcome');
const methods = find('methods');
const access = find('access');
const confirmScreen = find('confirmation');
const resetForm = find('reset-form');
const connectionError = 'Verifique sua conexão e tente novamente.';
const returnMessages = {
  erro:'O link pode ter expirado ou ter sido aberto em outro navegador. Entre com sua conta ou solicite outra confirmação.',
  vinculo:'Essa conta não pôde ser vinculada. Se ela já estiver em uso em outro cadastro, use outro e-mail.',
  senha:'Senha atualizada. Selecione Entrar para continuar com o convite.',
  'google-erro':'Não foi possível conectar ao Google. Tente novamente.',
  'google-cancelado':'A autenticação com Google foi cancelada.',
  'google-conta':'Não foi possível utilizar esta conta. Escolha outra conta ou entre com seu cadastro existente.',
};
let signUp = false;
let invite;
let mailbox = '';
let revision = 0;

const inviteInput = () => ({...(invite===undefined?{}:{invite}),...(onboarding?{invited:true}:{})});

async function request(operation, data) {
  let response;
  try {
    response=await fetch('/conta/api/'+operation,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
    });
  } catch {
    throw new Error(connectionError);
  }
  const result=await response.json().catch(()=>null);
  if (!response.ok || !result) {
    const error=new Error(result?.message || 'O serviço está temporariamente indisponível. Tente novamente.');
    error.confirmation=result?.confirmation;
    throw error;
  }
  return result;
}

async function send(button, operation, data, onSuccess, feedback=status, onError) {
  if (button.disabled) return;
  button.disabled=true;
  button.form?.setAttribute('aria-busy','true');
  feedback.textContent={cadastro:'Criando conta...',google:'Conectando ao Google...'}[operation] || 'Aguarde um momento...';
  try {
    const result=await request(operation,data);
    feedback.textContent='';
    onSuccess(result);
  } catch (error) {
    if (!onError?.(error)) notify(error.message,'error');
    feedback.textContent='';
  } finally {
    button.form?.removeAttribute('aria-busy');
    button.disabled=false;
  }
}

function setScreen(screen) {
  for (const section of [welcome,methods,access,confirmScreen,find('password-reset')]) {
    section.hidden=section!==screen && !(screen===methods && section===welcome);
  }
  status.textContent='';
}

function displayGoogle(enabled, demo) {
  const button=find('continue-google');
  find('google').hidden=!enabled && !demo;
  find('method-separator').hidden=!onboarding || (!enabled && !demo);
  button.disabled=!enabled;
  if (enabled) button.removeAttribute('aria-describedby');
  else button.setAttribute('aria-describedby','google-note');
  find('google-note').hidden=enabled;
}

function showReturnMessage() {
  const result=params.get('retorno');
  if (result) notify(returnMessages[result] || returnMessages.erro,result==='senha' || result==='google-cancelado'?'info':'error');
  params.delete('retorno');
}

function acceptInvite(result) {
  invite=undefined;
  if (location.hash || params.has('retorno')) history.replaceState(null,'',location.pathname);
  find('welcome-name').textContent='Bem-vindo, '+result.name+'!';
  find('welcome-message').textContent='Crie sua conta para acessar sua ficha de treino.';
  find('account-brand').textContent=result.brand?.name || 'TRAINING';
  const subtitle=find('account-subtitle');
  subtitle.textContent=result.brand?.subtitle || '';
  subtitle.hidden=!subtitle.textContent;
  applyBrandTheme(result.brand);
  const logo=find('account-logo');
  const defaultLogo=find('default-logo');
  logo.hidden=true;
  defaultLogo.hidden=false;
  if (result.hasLogo) {
    logo.onload=()=>{logo.hidden=false;defaultLogo.hidden=true;};
    logo.onerror=()=>{logo.hidden=true;defaultLogo.hidden=false;};
    logo.src='/conta/marca.png';
  } else logo.removeAttribute('src');
  find('demo-mail').hidden=!result.demo;
  displayGoogle(result.providers?.google,result.demo);
  setScreen(methods);
  showReturnMessage();
  find('welcome-name').focus();
}

async function checkInvitation() {
  const attempt=++revision;
  setScreen(welcome);
  find('retry-invite').hidden=true;
  find('unavailable-login').hidden=true;
  find('welcome-name').textContent='Verificando convite';
  find('welcome-message').textContent='Aguarde um instante.';
  try {
    const result=await request('convite',inviteInput());
    if (attempt===revision) acceptInvite(result);
  } catch (error) {
    if (attempt!==revision) return;
    find('welcome-name').textContent='Não foi possível abrir o convite';
    find('welcome-message').textContent=error.message;
    find('retry-invite').hidden=false;
    find('unavailable-login').hidden=false;
    find('welcome-name').focus();
  }
}

function readInvitationLink() {
  if (location.hash) {
    const fragment=location.hash.slice(1);
    invite=/^[\w-]{32}$/.test(fragment)?fragment:new URLSearchParams(fragment).get('convite');
  }
  if (onboarding) void checkInvitation();
  else {
    if (location.hash) history.replaceState(null,'',location.pathname+location.search);
    find('invite-note').hidden=!invite;
    showCredentials(false,false);
  }
}

function showCredentials(create, focus=true) {
  signUp=create;
  setScreen(access);
  emailField.value=mailbox || emailField.value;
  password.value=confirmation.value='';
  password.autocomplete=create?'new-password':'current-password';
  find('password-help').hidden=!create;
  for (const field of [emailField,password,confirmation]) clearFieldError(field);
  confirmation.disabled=!create;
  find('creation-fields').hidden=!create;
  setPasswordVisibility(false);
  find('heading').textContent=create?'Crie sua conta':'Entre na sua conta';
  find('submit').textContent=create?'Criar conta':'Entrar';
  find('recovery').hidden=create;
  find('back-access').hidden=!onboarding && !invite;
  find('back-access').textContent=onboarding?'Voltar':create?'Já tenho conta':'Criar conta com e-mail';
  if (!onboarding && !create && knownGoogle) {
    methods.removeAttribute('aria-labelledby');
    methods.setAttribute('aria-label','Entrar com outro método');
    find('toggle-signup').hidden=true;
    find('signin-choice').hidden=true;
    displayGoogle(knownGoogle,false);
    methods.hidden=false;
  }
  if (focus) find('heading').focus();
}

function setPasswordVisibility(visible) {
  password.type=confirmation.type=visible?'text':'password';
  const reveal=find('reveal-password');
  reveal.textContent=visible?'Ocultar senha':'Mostrar senha';
  reveal.setAttribute('aria-pressed',String(visible));
}

function fieldError(field) {
  return find((field.form===resetForm?'reset-':'')+field.name+'-error');
}

function passwordHint(field) {
  return field===password && signUp ? 'password-help' : field===resetForm.elements.password ? 'reset-help' : '';
}

function clearFieldError(field) {
  field.removeAttribute('aria-invalid');
  fieldError(field).hidden=true;
  const hint=passwordHint(field);
  if (hint) field.setAttribute('aria-describedby',hint);
  else field.removeAttribute('aria-describedby');
}

function invalidate(field,message) {
  const error=fieldError(field);
  const hint=passwordHint(field);
  if (hint && message===passwordLengthMessage) error.hidden=true;
  else {error.textContent=message;error.hidden=false;}
  field.setAttribute('aria-invalid','true');
  field.setAttribute('aria-describedby',[hint,!error.hidden?error.id:null].filter(Boolean).join(' '));
  field.focus();
}

for (const field of [emailField,password,confirmation,resetForm.elements.password,resetForm.elements.confirmation]) {
  field.addEventListener('input',()=>{
    if (!field.hasAttribute('aria-invalid')) return;
    clearFieldError(field);
    status.textContent='';
  });
}

function showConfirmation(message) {
  if (!onboarding) {
    status.textContent=message;
    return;
  }
  setScreen(confirmScreen);
  find('confirmation-message').textContent=message;
  find('confirmation-heading').focus();
}

function backToMethods(button) {
  if (!onboarding) {
    showCredentials(!signUp);
    return;
  }
  setScreen(methods);
  button.focus();
}

find('retry-invite').addEventListener('click',()=>void checkInvitation());
find('toggle-signup').addEventListener('click',()=>showCredentials(true));
find('existing-account').addEventListener('click',()=>showCredentials(false));
find('confirm-signin').addEventListener('click',()=>showCredentials(false));
find('back-access').addEventListener('click',()=>backToMethods(find(signUp?'toggle-signup':'existing-account')));
find('back-confirmation').addEventListener('click',()=>backToMethods(find('toggle-signup')));
find('reveal-password').addEventListener('click',()=>setPasswordVisibility(password.type==='password'));

credentials.addEventListener('submit',event=>{
  event.preventDefault();
  for (const field of [emailField,password,confirmation]) clearFieldError(field);
  if (!emailField.value) return invalidate(emailField,'Preencha este campo.');
  if (!emailField.validity.valid || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailField.value)) return invalidate(emailField,'Informe um e-mail válido.');
  if (!password.value) return invalidate(password,'Preencha este campo.');
  if (signUp && !validStudentPassword(password.value)) return invalidate(password,passwordLengthMessage);
  if (signUp && !confirmation.value) return invalidate(confirmation,'Preencha este campo.');
  if (signUp && password.value!==confirmation.value) return invalidate(confirmation,passwordMismatchMessage);
  mailbox=emailField.value;
  const data={email:mailbox,password:password.value,...(signUp?{confirmation:confirmation.value}:{}),...inviteInput()};
  setPasswordVisibility(false);
  void send(event.submitter || find('submit'),signUp?'cadastro':'entrar',data,result=>{
    password.value=confirmation.value='';
    if (result.open) {
      const url=new URL(result.open,location.origin);
      url.searchParams.set('aviso','login');
      location.assign(url);
    } else showConfirmation(result.message);
  },status,error=>{
    if (!error.confirmation) return false;
    password.value=confirmation.value='';
    showConfirmation(error.message);
    return true;
  });
});
find('resend').addEventListener('click',event=>{
  void send(event.currentTarget,'reenviar',{email:mailbox,...inviteInput()},result=>{
    status.textContent=result.message;
  });
});

find('continue-google').addEventListener('click',event=>{
  void send(event.currentTarget,'google',inviteInput(),result=>location.assign(result.authorize));
});
find('recovery-form').addEventListener('submit',event=>{
  event.preventDefault();
  void send(event.submitter,'recuperar',Object.fromEntries(new FormData(event.currentTarget)),
    result=>{status.textContent=result.message;});
});
resetForm.addEventListener('submit',event=>{
  event.preventDefault();
  const {password,confirmation}=resetForm.elements;
  for (const field of [password,confirmation]) clearFieldError(field);
  if (!password.value) return invalidate(password,'Preencha este campo.');
  if (!validStudentPassword(password.value)) return invalidate(password,passwordLengthMessage);
  if (!confirmation.value) return invalidate(confirmation,'Preencha este campo.');
  if (password.value!==confirmation.value) return invalidate(confirmation,passwordMismatchMessage);
  const data=Object.fromEntries(new FormData(resetForm));
  void send(event.submitter,'atualizar-senha',data,()=>{
    resetForm.reset();
    if (params.has('convite')) {
      location.assign('/conta/convite/?retorno=senha');
      return;
    }
    history.replaceState(null,'','/conta/');
    showCredentials(false);
    notify('Senha atualizada. Entre novamente.','success');
  });
});

if (!onboarding && params.get('senha')==='1') {
  setScreen(find('password-reset'));
  find('return-invite').hidden=!params.has('convite');
} else {
  readInvitationLink();
  window.addEventListener('hashchange',readInvitationLink);
  if (!onboarding) showReturnMessage();
}
