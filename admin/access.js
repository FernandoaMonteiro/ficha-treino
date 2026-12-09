export const SESSION_KEY = 'training-admin-session';
export const RECOVERY_KEY = 'training-admin-recovery';
const ACTIVITY_KEY = 'training-admin-last-activity';
export const ADMIN_IDLE_MS = 30 * 60 * 1000;

export function markAdminActivity(storage = globalThis.sessionStorage, now = Date.now()) {
  storage.setItem(ACTIVITY_KEY, String(now));
}

function adminActivityValid(storage, now = Date.now()) {
  const last = Number(storage.getItem(ACTIVITY_KEY));
  return last > 0 && last <= now && now - last < ADMIN_IDLE_MS;
}

export async function getActiveAdminSession(client, storage = globalThis.sessionStorage) {
  if (!adminActivityValid(storage)) {
    if (storage.getItem(SESSION_KEY)) {
      // SDK sign-out revokes the current Auth session when the service is reachable.
      try {
        await client.auth.signOut({ scope: 'local' });
      } finally {
        storage.removeItem(SESSION_KEY);
      }
    }
    storage.removeItem(ACTIVITY_KEY);
    return null;
  }
  const { session } = readResult(await client.auth.getSession());
  return session;
}

export function watchAdminActivity(onIdle, storage = globalThis.sessionStorage) {
  const check = () => {
    if (storage.getItem(SESSION_KEY) && !adminActivityValid(storage)) onIdle();
  };
  function activity(event) {
    if (event.isTrusted && storage.getItem(SESSION_KEY) && adminActivityValid(storage)) markAdminActivity(storage);
    else check();
  }
  for (const event of ['pointerdown', 'keydown', 'scroll']) {
    document.addEventListener(event, activity, { passive: true });
  }
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  setInterval(check, 15_000);
}

export function createAuthClient(config, { recovery = false, storage = globalThis.sessionStorage } = {}) {
  return globalThis.supabase.createClient(config.url, config.publishableKey, {
    auth: {
      flowType: 'pkce',
      storage,
      storageKey: recovery ? RECOVERY_KEY : SESSION_KEY,
      detectSessionInUrl: false,
      autoRefreshToken: !recovery,
      persistSession: true,
    },
  });
}

export function readResult({ data, error }) {
  if (error) throw error;
  return data;
}

export async function getAdminAccess(client, { recovery = false } = {}) {
  const session = recovery
    ? readResult(await client.auth.getSession()).session
    : await getActiveAdminSession(client);
  if (!session) return { state: 'signed-out' };

  // O banco decide a elegibilidade e se o JWT já tem TOTP em AAL2.
  const { user } = readResult(await client.auth.getUser(session.access_token));
  if (!user) return { state: 'signed-out' };
  const state = readResult(await client.rpc('admin_access_status'));
  if (state === 'factor-required') {
    const { totp } = readResult(await client.auth.mfa.listFactors());
    return { state, factors: totp.filter(factor => factor.status === 'verified') };
  }
  return { state, userId: user.id };
}

export async function enrollFirstTotp(client) {
  if ((await getAdminAccess(client)).state !== 'enrollment-required') {
    throw new Error('Enrollment unavailable');
  }
  const { all } = readResult(await client.auth.mfa.listFactors());
  for (const factor of all.filter(item => item.factor_type === 'totp' && item.status === 'unverified')) {
    readResult(await client.auth.mfa.unenroll({ factorId: factor.id }));
  }
  return readResult(await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Autenticador TRAINING' }));
}

export async function exchangeRecoveryCode(client, code) {
  const result = readResult(await client.auth.exchangeCodeForSession(code));
  if (result.redirectType !== 'recovery' || !result.session) {
    await client.auth.signOut({ scope: 'local' });
    return false;
  }
  return true;
}
