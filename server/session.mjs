import { randomBytes, createHash } from 'node:crypto';
import { UpstreamError } from './supabase.mjs';

export const SESSION_LIFETIME = 24 * 60 * 60 * 1000;
export const SESSION_IDLE = 2 * 60 * 60 * 1000;
const MAX_SESSIONS = 2000;
const MAX_BUCKETS = 4000;

export const randomToken = (size = 24) => randomBytes(size).toString('base64url');
export const digest = input => '\\x' + createHash('sha256').update(input).digest('hex');
export const isToken = input => typeof input === 'string' && /^[\w-]{32}$/.test(input);

function expired(session, now) {
  return session.deadline <= now || session.lastSeen + SESSION_IDLE <= now;
}

export async function revokeSession(auth, session) {
  if (!session) return;
  try {
    await auth('/auth/v1/logout?scope=local', { method: 'POST', token: session.accessToken });
  } catch {
    // O servidor descarta sua sessão sem registrar tokens.
  }
}

export function createSessions(auth) {
  const sessions = new Map();
  function remove(id) {
    const removed = sessions.get(id);
    sessions.delete(id);
    return removed;
  }
  const revoke = session => revokeSession(auth, session);
  function create(link, device, userId, tokens) {
    const now = Date.now();
    for (const [key, session] of sessions) {
      if (expired(session, now)) sessions.delete(key);
    }
    if (sessions.size >= MAX_SESSIONS) return null;
    const id = randomToken();
    sessions.set(id, {
      link, device, userId, deadline: now + SESSION_LIFETIME, lastSeen: now,
      accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
      expiresAt: now + Number(tokens.expires_in) * 1000,
    });
    return id;
  }

  async function get(id, link, device) {
    const session = sessions.get(id);
    const now = Date.now();
    if (!session || session.link !== link || session.device !== device) return null;
    if (expired(session, now)) {
      remove(id);
      return null;
    }
    if (session.expiresAt - now < 15_000) {
      session.refreshing ||= auth('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST', body: { refresh_token: session.refreshToken },
      }).then(tokens => {
        if (tokens.user?.id !== session.userId) {
          remove(id);
          return;
        }
        session.accessToken = tokens.access_token;
        session.refreshToken = tokens.refresh_token;
        session.expiresAt = Date.now() + Number(tokens.expires_in) * 1000;
      }).finally(() => { session.refreshing = null; });
      try {
        await session.refreshing;
      } catch (error) {
        if (error instanceof UpstreamError && (error.status === 400 || error.status === 401)) {
          remove(id);
          return null;
        }
        throw error;
      }
    }
    if (sessions.get(id) !== session) return null;
    const checkedAt = Date.now();
    if (expired(session, checkedAt)) {
      remove(id);
      return null;
    }
    session.lastSeen = checkedAt;
    return session;
  }
  return {
    create, get, revoke,
    async logout(id, link, device) {
      const session = sessions.get(id);
      if (session?.link === link && session.device === device) {
        remove(id);
        if (session.refreshing) await session.refreshing.catch(() => {});
        await revoke(session);
      }
    },
  };
}

export function createRateLimit() {
  const buckets = new Map();
  return (ip, link) => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    const limits = [['ip:', ip, 30], ['link:', link, 8]];
    if (buckets.size + limits.length >= MAX_BUCKETS) {
      for (const [key, bucket] of buckets) {
        if (bucket.since <= cutoff) buckets.delete(key);
      }
    }
    for (const [prefix, value] of limits) {
      if (!buckets.has(prefix+value) && buckets.size >= MAX_BUCKETS) return false;
    }
    const active = limits.map(([prefix, value, max]) => {
      const key = prefix + value;
      let bucket = buckets.get(key);
      if (!bucket || bucket.since <= cutoff) {
        bucket = { since: Date.now(), attempts: 0 };
        buckets.set(key, bucket);
      }
      return { bucket, max };
    });
    if (active.some(({ bucket, max }) => bucket.attempts >= max)) return false;
    for (const { bucket } of active) bucket.attempts++;
    return true;
  };
}
