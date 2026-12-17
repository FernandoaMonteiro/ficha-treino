const {notify,showAccountNotice}=await import(import.meta.url.includes('/aluno/publico/')
  ? './js/notifications.js' : '../js/notifications.js');
const login = document.querySelector('#login');
const session = document.querySelector('#session');
const status = document.querySelector('#status');
const form = document.querySelector('#login-form');
const accountState = document.querySelector('#account-state');
const requestBrowser = document.querySelector('#request-browser');
const accountMessages = {
  pending:'Seu cadastro foi recebido. Aguarde a aprovação do treinador.',
  refused:'O treinador recusou esta solicitação. Fale com ele para mais informações.',
  expired:'Seu acompanhamento venceu. Fale com o treinador para renovar.',
  blocked:'Seu acesso foi bloqueado. Fale com o treinador.',
  active:'Este navegador ainda não foi autorizado. Você pode solicitar a substituição ao treinador.',
};

async function action(name, payload) {
  const response = await fetch('./api/'+name, {
    method: payload ? 'POST' : 'GET',
    ...(payload ? { headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload) } : {}),
  }).catch(()=>{throw new Error('Conecte-se à internet para verificar seu acesso.');});
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Não foi possível concluir a operação.');
  return data;
}

async function showSession() {
  try {
    const { active, account, managed, state, requestPending } = await action('sessao');
    login.hidden = active || managed || Boolean(state);
    document.querySelector('#account-link').hidden = !account || active || Boolean(state);
    accountState.hidden = active || !state;
    requestBrowser.hidden = state!=='active' || requestPending;
    document.querySelector('#account-message').textContent = requestPending
      ? 'Pedido enviado. Aguarde a aprovação do treinador.' : accountMessages[state] || '';
    session.hidden = !active;
    if (active || state==='active') showAccountNotice();
    status.textContent = '';
  } catch {
    notify('Não foi possível verificar o acesso. Atualize a página.','error');
  }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  try {
    await action('entrar', Object.fromEntries(new FormData(form)));
    location.assign('./ficha/');
  } catch (error) {
    notify(error.message,'error');
  } finally {
    form.reset();
    button.disabled = false;
  }
});
async function exit(event) {
  event.preventDefault();
  try {
    await action('sair', {});
    await showSession();
    notify('Sessão encerrada.','success');
  } catch {
    notify('Não foi possível encerrar a sessão. Tente novamente.','error');
  }
}
document.querySelector('#exit').addEventListener('submit',exit);
document.querySelector('#account-exit').addEventListener('submit',exit);
requestBrowser.addEventListener('click',async()=>{
  requestBrowser.disabled=true;
  try {
    await action('solicitar-navegador',{});
    await showSession();
  } catch(error) {
    notify(error.message,'error');
  } finally {
    requestBrowser.disabled=false;
  }
});
void showSession();
