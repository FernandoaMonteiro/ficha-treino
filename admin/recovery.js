import { supabaseConfig } from './config.js';
import { createAuthClient, exchangeRecoveryCode, getAdminAccess, readResult } from './access.js';
import { handleSubmit, showFactors, showPanel, showStatus } from './ui.js';

const recoveryUrl = new URL('./recovery.html', location.href);
const callback = new URL(location.href);
const code = callback.searchParams.get('code');
const isCallback = Boolean(code || callback.searchParams.has('error') || callback.hash);
history.replaceState(null, '', recoveryUrl.pathname);
const invalidLink = 'Link indisponível. Solicite outro e abra-o na mesma aba em que fez o pedido.';

async function start() {
  const client = createAuthClient(supabaseConfig, { recovery: true });
  const requestForm = document.querySelector('#request-form');
  const passwordForm = document.querySelector('#password-form');
  let recoveryUserId;
  let factors = [];
  const factorForm = document.querySelector('#recovery-factor');

  async function openPasswordPanel() {
    const access = await getAdminAccess(client, { recovery: true });
    if (access.state === 'factor-required' && access.factors.length) {
      factors = access.factors;
      showFactors(factorForm, factors);
      showPanel('factor', { focus: true });
      showStatus('');
      return;
    }
    // Sem fator prévio, o primeiro acesso pode definir a senha, mas segue sem direitos administrativos.
    if (!['authorized', 'enrollment-required'].includes(access.state)) throw new Error('Invalid recovery session');
    const { user } = readResult(await client.auth.getUser());
    recoveryUserId = user.id;
    showPanel('password', { focus: true });
    showStatus('');
  }

  handleSubmit(requestForm, async values => {
    showStatus('Enviando solicitação…');
    try {
      await client.auth.resetPasswordForEmail(String(values.get('email')).trim(), {
        redirectTo: recoveryUrl.href,
      });
    } catch {
      // A mesma resposta evita revelar dados sobre o endereço consultado.
    }
    requestForm.reset();
    showStatus('Se o endereço puder receber a mensagem, você receberá um link. Abra-o nesta mesma aba.');
  });

  handleSubmit(factorForm, async values => {
    const selected = factors.find(item => item.id === values.get('factor'));
    if (!selected) return;
    try {
      readResult(await client.auth.mfa.challengeAndVerify({ factorId: selected.id, code: String(values.get('code')) }));
      await openPasswordPanel();
    } catch {
      showStatus('Não foi possível validar o código. Tente novamente.');
    } finally {
      factorForm.reset();
    }
  });

  handleSubmit(passwordForm, async values => {
    const password = String(values.get('password'));
    if (password !== values.get('confirmation')) {
      showStatus('As senhas precisam ser iguais.');
      return;
    }
    try {
      const access = await getAdminAccess(client, { recovery: true });
      const { user } = readResult(await client.auth.getUser());
      if (!recoveryUserId || user.id !== recoveryUserId || !['authorized', 'enrollment-required'].includes(access.state)) {
        showPanel('request', { focus: true });
        showStatus(invalidLink);
        return;
      }
      readResult(await client.auth.updateUser({ password }));
      recoveryUserId = undefined;
      showPanel('complete', { focus: true });
      const { error } = await client.auth.signOut({ scope: 'global' });
      showStatus(error
        ? 'Senha alterada. Não foi possível confirmar a saída das demais sessões.'
        : 'Senha alterada. Entre novamente com a nova senha.');
    } catch {
      showStatus('Não foi possível concluir a recuperação. Confira a senha ou solicite outro link.');
    } finally {
      passwordForm.reset();
    }
  });

  if (!isCallback) {
    showPanel('request');
    return;
  }
  try {
    if (!code || !await exchangeRecoveryCode(client, code)) throw new Error('Invalid recovery code');
    await openPasswordPanel();
  } catch {
    await client.auth.signOut({ scope: 'local' });
    showPanel('request', { focus: true });
    showStatus(invalidLink);
  }
}

start().catch(() => {
  showPanel('unavailable');
  showStatus('Não foi possível iniciar a recuperação de senha neste navegador.');
});
