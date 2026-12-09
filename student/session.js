const login = document.querySelector('#login');
const session = document.querySelector('#session');
const status = document.querySelector('#status');
const form = document.querySelector('#login-form');

async function action(name, payload) {
  const response = await fetch('./api/'+name, {
    method: payload ? 'POST' : 'GET',
    ...(payload ? { headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Não foi possível concluir a operação.');
  return data;
}

async function showSession() {
  try {
    const { active } = await action('sessao');
    login.hidden = active;
    session.hidden = !active;
    status.textContent = '';
  } catch {
    status.textContent = 'Não foi possível verificar o acesso. Atualize a página.';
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
    status.textContent = error.message;
  } finally {
    form.reset();
    button.disabled = false;
  }
});
document.querySelector('#exit').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await action('sair', {});
    await showSession();
    status.textContent = 'Sessão encerrada.';
  } catch {
    status.textContent = 'Não foi possível encerrar a sessão. Tente novamente.';
  }
});
void showSession();
