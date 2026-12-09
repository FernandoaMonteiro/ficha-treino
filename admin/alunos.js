import { supabaseConfig } from './config.js';
import { createAuthClient, getActiveAdminSession, getAdminAccess, watchAdminActivity } from './access.js';
import { handleSubmit, showStatus } from './ui.js';

const content = document.querySelector('#management');
const lookup = document.querySelector('#lookup');
const accessPanel = document.querySelector('#access');
const manage = document.querySelector('#manage');
const delivery = document.querySelector('#delivery');
const receipt = document.querySelector('#receipt');
let current;

function clearReceipt() {
  receipt.textContent = '';
  delivery.hidden = true;
}
function presentReceipt(data) {
  receipt.textContent = ['Link: '+data.link, data.password && 'Senha: '+data.password,
    data.activation && 'Código de autorização: '+data.activation].filter(Boolean).join('\n');
  delivery.hidden = false;
}
function showAccess(data) {
  current = data;
  lookup.elements.link.value = data.link;
  document.querySelector('#summary').textContent = (data.name || 'Acesso criado')+' · '+
    (data.blocked ? 'Bloqueado' : 'Válido até '+new Date(data.expiresAt).toLocaleString('pt-BR'))+
    ' · '+(data.browserAuthorized ? 'Navegador autorizado' : 'Sem navegador autorizado');
  accessPanel.hidden = false;
}

async function start() {
  if (!supabaseConfig.studentManagement) throw new Error('A operação requer o servidor da ficha.');
  const client = createAuthClient(supabaseConfig);
  if ((await getAdminAccess(client)).state !== 'authorized') throw new Error('Acesso administrativo indisponível.');
  content.hidden = false;
  showStatus('');
  watchAdminActivity(() => {
    clearReceipt();
    content.hidden = true;
    showStatus('Sua sessão terminou. Entre novamente na área administrativa.');
    void getActiveAdminSession(client).catch(() => {});
  });

  async function call(path, payload) {
    const session = await getActiveAdminSession(client);
    if (!session) throw new Error('Entre novamente na área administrativa.');
    const response = await fetch('/api/admin/'+path,{
      method: payload ? 'POST' : 'GET',
      headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
      ...(payload ? {body:JSON.stringify(payload)} : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Não foi possível concluir a operação.');
    return data;
  }
  handleSubmit(document.querySelector('#provision'), async values => {
    clearReceipt();
    try {
      const data = await call('alunos',{
        name:values.get('name'), email:values.get('email'), expiresAt:new Date(values.get('expiresAt')).toISOString(),
      });
      showAccess(data);
      presentReceipt(data);
      document.querySelector('#provision').reset();
      showStatus('Acesso criado.');
    } catch (error) { showStatus(error.message); }
  });
  handleSubmit(lookup, async values => {
    clearReceipt();
    accessPanel.hidden = true;
    current = undefined;
    try {
      const input = String(values.get('link')).trim();
      const id = input.match(/(?:^|\/aluno\/)([a-f0-9-]{36})\/?$/)?.[1];
      if (!id) throw new Error('Informe um link individual ou identificador válido.');
      showAccess(await call('acessos/'+id));
      showStatus('');
    } catch (error) { showStatus(error.message); }
  });
  manage.elements.operation.addEventListener('change', () => {
    const renewal = manage.elements.operation.value === 'renew';
    document.querySelector('#renewal-date').hidden = !renewal;
    manage.elements.expiresAt.required = renewal;
  });
  handleSubmit(manage, async values => {
    if (!current) return;
    clearReceipt();
    try {
      const operation = values.get('operation');
      const data = await call('acessos/'+current.id,{
        operation,revision:current.revision,
        ...(operation === 'renew' ? {expiresAt:new Date(values.get('expiresAt')).toISOString()} : {}),
      });
      showAccess(data);
      if (data.activation) presentReceipt(data);
      showStatus('Acesso atualizado.');
    } catch (error) { showStatus(error.message); }
  });
  document.querySelector('#clear-receipt').addEventListener('click',clearReceipt);
  window.addEventListener('pagehide',clearReceipt);
  client.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT') {
      clearReceipt();
      content.hidden = true;
      showStatus('Entre novamente na área administrativa.');
    }
  });
}
start().catch(error => showStatus(error.message));
