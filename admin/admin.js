import { supabaseConfig } from './config.js';
import { createAuthClient, enrollFirstTotp, getAdminAccess, markAdminActivity, readResult, watchAdminActivity } from './access.js';
import { handleSubmit, showFactors, showPanel, showStatus } from './ui.js';
import { applyBrandTheme } from './theme.js';
import { connectInbox } from './inbox.js';

const credentialsMessage = 'Não foi possível entrar. Confira os dados ou use a recuperação de senha.';
const loginForm = document.querySelector('#login-form');
const factorForm = document.querySelector('#factor-form');
const enrollForm = document.querySelector('#enroll-form');
const confirmForm = document.querySelector('#enroll-confirm');
const qr = document.querySelector('#totp-qr');
const manual = document.querySelector('#totp-manual');
const secret = document.querySelector('#totp-secret');
const copySecret = document.querySelector('#copy-totp-secret');
const copyFeedback = document.querySelector('#totp-copy-feedback');
const rememberedEmailKey = 'training.admin.rememberedEmail';
const emailInput = loginForm.elements.email;
const rememberEmail = loginForm.elements.rememberEmail;

function restoreEmail() {
  try {
    const email = localStorage.getItem(rememberedEmailKey);
    rememberEmail.checked = Boolean(email);
    if (email) emailInput.value = email;
  } catch {}
}

function saveEmailPreference() {
  try {
    if (rememberEmail.checked && emailInput.value && emailInput.validity.valid) {
      localStorage.setItem(rememberedEmailKey,emailInput.value.trim());
    } else {
      localStorage.removeItem(rememberedEmailKey);
    }
  } catch {}
}

function start() {
  const client = createAuthClient(supabaseConfig);
  const inbox = connectInbox(client);
  const google = document.querySelector('#admin-google');
  google.hidden = !supabaseConfig.adminGoogle;
  document.querySelector('#student-management').hidden = !supabaseConfig.studentManagement;
  for (const link of document.querySelectorAll('.training-editor')) link.hidden = !supabaseConfig.trainingEditor;
  restoreEmail();
  rememberEmail.addEventListener('change',saveEmailPreference);
  emailInput.addEventListener('change',saveEmailPreference);
  let revision = 0;
  let locked = false;
  let currentState;
  let factors = [];
  let pendingFactor;

  function clearEnrollment() {
    pendingFactor = undefined;
    qr.removeAttribute('src');
    secret.textContent = '';
    copyFeedback.textContent = '';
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
        showStatus(afterLogin || previousState==='factor-required'?'Login realizado com sucesso!':'',
          afterLogin || previousState==='factor-required'?'success':undefined);
        if(previousState!=='authorized') {
          void inbox.refresh();
          void client.from('brand_settings').select('light_palette,dark_palette').maybeSingle()
            .then(({data})=>{if(currentState==='authorized' && data) applyBrandTheme(data);});
        }
      } else if (result.state === 'enrollment-required') {
        showPanel(pendingFactor ? 'enroll-code' : 'enroll', { focus: afterLogin });
        if (afterLogin) showStatus('');
      } else if (result.state === 'factor-required' && result.factors.length) {
        factors = result.factors;
        showFactors(factorForm, factors);
        showPanel('factor', { focus: afterLogin || previousState !== 'factor-required' });
        showStatus('');
      } else {
        applyBrandTheme(null);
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

  google.addEventListener('click', async () => {
    google.disabled = true;
    showStatus('Abrindo o Google…');
    try {
      readResult(await client.auth.signInWithOAuth({
        provider: 'google', options: {redirectTo: new URL('./',location.href).href,queryParams:{prompt:'select_account'}},
      }));
    } catch {
      showStatus('Não foi possível abrir o Google. Tente novamente.','error');
      google.disabled = false;
    }
  });

  async function exchangeGoogleReturn() {
    if (!supabaseConfig.adminGoogle) return false;
    const url = new URL(location.href);
    const code = url.searchParams.get('code');
    if (!code && !url.searchParams.has('error')) return false;
    history.replaceState(null,'',url.pathname);
    try {
      if (!code) throw new Error('OAuth indisponível');
      const {session} = readResult(await client.auth.exchangeCodeForSession(code));
      if (!session) throw new Error('Sessão indisponível');
      markAdminActivity();
      return true;
    } catch {
      showStatus('Não foi possível entrar com Google. Tente novamente.','error');
      return false;
    }
  }

  handleSubmit(loginForm, async values => {
    saveEmailPreference();
    const signedIn = await withLock(async () => {
      showStatus('Verificando acesso…');
      try {
        readResult(await client.auth.signInWithPassword({
          email: String(values.get('email')).trim(), password: String(values.get('password')),
        }));
        markAdminActivity();
        return true;
      } catch {
        showStatus(credentialsMessage,'error');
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

  copySecret.addEventListener('click', async () => {
    const factor = pendingFactor;
    if (!factor || !secret.textContent) return;
    try {
      await navigator.clipboard.writeText(secret.textContent);
      if (pendingFactor === factor) copyFeedback.textContent = 'Chave copiada. Cole-a no autenticador.';
    } catch {
      if (pendingFactor !== factor) return;
      const range = document.createRange();
      range.selectNodeContents(secret);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copyFeedback.textContent = 'Selecione e copie a chave manualmente.';
    }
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
        restoreEmail();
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
  const oauthReturn = exchangeGoogleReturn();
  client.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT') inbox.reset();
    // As consultas seguintes precisam rodar fora do callback do SDK.
    if (['INITIAL_SESSION', 'TOKEN_REFRESHED', 'SIGNED_OUT', 'USER_UPDATED'].includes(event)) {
      setTimeout(async () => {
        const afterLogin = event === 'INITIAL_SESSION' && await oauthReturn;
        if (currentState !== 'signed-out' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') {
          void checkAccess({afterLogin});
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
