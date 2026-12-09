import { supabaseConfig } from './config.js';
import { createAuthClient, enrollFirstTotp, getAdminAccess, markAdminActivity, readResult, watchAdminActivity } from './access.js';
import { handleSubmit, showFactors, showPanel, showStatus } from './ui.js';

const credentialsMessage = 'Não foi possível entrar. Confira os dados ou use a recuperação de senha.';
const loginForm = document.querySelector('#login-form');
const factorForm = document.querySelector('#factor-form');
const enrollForm = document.querySelector('#enroll-form');
const confirmForm = document.querySelector('#enroll-confirm');
const qr = document.querySelector('#totp-qr');
const manual = document.querySelector('#totp-manual');
const secret = document.querySelector('#totp-secret');

function start() {
  const client = createAuthClient(supabaseConfig);
  document.querySelector('#student-management').hidden = !supabaseConfig.studentManagement;
  let revision = 0;
  let locked = false;
  let currentState;
  let factors = [];
  let pendingFactor;

  function clearEnrollment() {
    pendingFactor = undefined;
    qr.removeAttribute('src');
    secret.textContent = '';
    manual.open = false;
    confirmForm.reset();
  }

  async function checkAccess({ afterLogin = false } = {}) {
    if (locked || currentState === 'leaving') return;
    const check = ++revision;
    try {
      const result = await getAdminAccess(client);
      if (check !== revision || locked) return;
      const previousState = currentState;
      currentState = result.state;
      if (result.state !== 'enrollment-required') clearEnrollment();
      if (result.state === 'authorized') {
        showPanel('authorized', { focus: afterLogin || previousState === 'factor-required' });
        showStatus('');
      } else if (result.state === 'enrollment-required') {
        showPanel(pendingFactor ? 'enroll-code' : 'enroll', { focus: afterLogin });
        if (afterLogin) showStatus('');
      } else if (result.state === 'factor-required' && result.factors.length) {
        factors = result.factors;
        showFactors(factorForm, factors);
        showPanel('factor', { focus: afterLogin || previousState !== 'factor-required' });
        showStatus('');
      } else {
        factors = [];
        showPanel('login');
        if (result.state === 'denied' || result.state === 'factor-required') {
          showStatus(credentialsMessage);
          await client.auth.signOut({ scope: 'local' });
        } else if (['authorized', 'factor-required', 'enrollment-required'].includes(previousState)) {
          showStatus('Sua sessão terminou. Entre novamente.');
        }
      }
    } catch {
      if (check !== revision || locked) return;
      currentState = 'signed-out';
      clearEnrollment();
      factors = [];
      showPanel('login');
      showStatus('Não foi possível validar sua sessão. Tente entrar novamente.');
    }
  }

  async function withLock(work) {
    if (locked) return;
    locked = true;
    revision++;
    try {
      return await work();
    } finally {
      locked = false;
    }
  }

  handleSubmit(loginForm, async values => {
    const signedIn = await withLock(async () => {
      showStatus('Verificando acesso…');
      try {
        readResult(await client.auth.signInWithPassword({
          email: String(values.get('email')).trim(), password: String(values.get('password')),
        }));
        markAdminActivity();
        return true;
      } catch {
        showStatus(credentialsMessage);
        return false;
      } finally {
        loginForm.elements.password.value = '';
      }
    });
    if (signedIn) await checkAccess({ afterLogin: true });
  });

  handleSubmit(enrollForm, async () => {
    await withLock(async () => {
      try {
        const result = await enrollFirstTotp(client);
        if (!/^data:image\/svg\+xml(?:;utf-8|;base64)?,/i.test(result.totp.qr_code)) {
          throw new Error('Unsupported QR image');
        }
        pendingFactor = result.id;
        qr.src = result.totp.qr_code;
        secret.textContent = result.totp.secret;
        showPanel('enroll-code', { focus: true });
        showStatus('');
      } catch {
        clearEnrollment();
        showStatus('Não foi possível gerar o QR Code. Tente novamente.');
      }
    });
  });

  async function verify(form, factorId, code) {
    if (!factorId) return;
    const verified = await withLock(async () => {
      try {
        readResult(await client.auth.mfa.challengeAndVerify({ factorId, code: String(code) }));
        return true;
      } catch {
        showStatus('Não foi possível validar o código. Tente novamente.');
        return false;
      } finally {
        form.elements.code.value = '';
      }
    });
    if (verified) {
      clearEnrollment();
      await checkAccess({ afterLogin: true });
    }
  }

  handleSubmit(confirmForm, values => verify(confirmForm, pendingFactor, values.get('code')));
  handleSubmit(factorForm, values => {
    const factor = factors.find(item => item.id === values.get('factor'));
    return verify(factorForm, factor?.id, values.get('code'));
  });

  async function logout() {
    await withLock(async () => {
      currentState = 'leaving';
      clearEnrollment();
      showPanel('signing-out');
      showStatus('Encerrando sessão…');
      try {
        readResult(await client.auth.signOut({ scope: 'local' }));
        currentState = 'signed-out';
        factors = [];
        loginForm.reset();
        factorForm.reset();
        showPanel('login', { focus: true });
        showStatus('Sessão encerrada.');
      } catch {
        showPanel('exit-error', { focus: true });
        showStatus('Não foi possível confirmar a saída. Tente novamente.');
      }
    });
  }

  for (const button of document.querySelectorAll('#logout, #cancel-factor, #retry-logout, [data-cancel-enrollment]')) {
    button.addEventListener('click', logout);
  }
  client.auth.onAuthStateChange(event => {
    // As consultas seguintes precisam rodar fora do callback do SDK.
    if (['INITIAL_SESSION', 'TOKEN_REFRESHED', 'SIGNED_OUT', 'USER_UPDATED'].includes(event)) {
      setTimeout(() => {
        if (currentState !== 'signed-out' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') {
          void checkAccess();
        }
      }, 0);
    }
  });
  function recheckVisibleAccess() {
    if (document.visibilityState === 'visible' && currentState === 'authorized') {
      showPanel('checking');
      void checkAccess();
    }
  }
  document.addEventListener('visibilitychange', recheckVisibleAccess);
  window.addEventListener('pagehide', clearEnrollment);
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      showPanel('checking');
      void checkAccess();
    }
  });
  setInterval(recheckVisibleAccess, 60_000);
  watchAdminActivity(() => {
    showPanel('checking');
    clearEnrollment();
    void checkAccess();
  });
}

try {
  start();
} catch {
  showPanel('unavailable');
  showStatus('Não foi possível iniciar a área administrativa neste navegador.');
}
