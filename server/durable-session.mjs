import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { digest, isToken, randomToken, revokeSession, SESSION_IDLE, SESSION_LIFETIME } from './session.mjs';
import { UpstreamError } from './supabase.mjs';

export function createDurableSessions(auth, rpc, key) {
  const pending = new Map();
  const reads = new Map();
  const expiry = session => Math.min(session.deadline, session.lastSeen + SESSION_IDLE);
  const binding = (id, link) => Buffer.from(id + ':' + link);
  const revoke = session => revokeSession(auth, session);

  function encrypt(session, id, link) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(binding(id, link));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(session)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }

  function decrypt(payload, id, link) {
    const data = Buffer.from(payload, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAAD(binding(id, link));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
  }

  function store(operation, id, link, record = {}) {
    return rpc('store_student_session', { operation, session_key: digest(id), link_id: link, ...record }, { privileged: true });
  }

  function write(operation, id, link, session, revision) {
    return store(operation, id, link, {
      payload: encrypt(session, id, link),
      expiry: new Date(expiry(session)).toISOString(),
      ...(revision === undefined ? {} : { expected_revision: revision }),
    });
  }

  function ordered(id, operation) {
    const result = (pending.get(id) || Promise.resolve()).catch(() => {}).then(operation);
    pending.set(id, result);
    return result.finally(() => { if (pending.get(id) === result) pending.delete(id); });
  }

  async function load(id, link, device) {
    const row = await store('get', id, link);
    if (!row) return null;
    let session;
    try {
      session = decrypt(row.payload, id, link);
    } catch {
      // Rotation to a different key requires users to log in again.
      return null;
    }
    if (session.deviceDigest !== digest(device) || expiry(session) <= Date.now()) return null;
    return { revision: row.revision, session };
  }

  return {
    revoke,
    async create(link, device, userId, tokens) {
      const id = randomToken();
      const now = Date.now();
      const session = {
        deviceDigest: digest(device), userId, deadline: now + SESSION_LIFETIME, lastSeen: now,
        accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
        expiresAt: now + Number(tokens.expires_in) * 1000,
      };
      return await write('create', id, link, session) ? id : null;
    },
    get(id, link, device) {
      if (!isToken(id) || !isToken(device)) return null;
      const sameRead = reads.get(id);
      if (sameRead?.link === link && sameRead.device === device) return sameRead.result;
      const result = ordered(id, async () => {
        const current = await load(id, link, device);
        if (!current) return null;
        const { revision, session } = current;
        let refreshed = false;
        if (session.expiresAt - Date.now() < 15_000) {
          let tokens;
          try {
            tokens = await auth('/auth/v1/token?grant_type=refresh_token', {
              method: 'POST', body: { refresh_token: session.refreshToken },
            });
          } catch (error) {
            if (!(error instanceof UpstreamError) || ![400, 401].includes(error.status)) throw error;
          }
          if (tokens?.user?.id !== session.userId || !tokens.access_token || !tokens.refresh_token) {
            await store('delete', id, link, { expected_revision: revision });
            return null;
          }
          refreshed = true;
          session.accessToken = tokens.access_token;
          session.refreshToken = tokens.refresh_token;
          session.expiresAt = Date.now() + Number(tokens.expires_in) * 1000;
        }

        const now = Date.now();
        if (expiry(session) <= now) return null;
        // One bounded write per minute during ordinary reads. Always save rotated tokens.
        if (refreshed || now - session.lastSeen >= 60_000) {
          session.lastSeen = now;
          if (!await write('update', id, link, session, revision)) return null;
        }
        return { ...session, device };
      });
      reads.set(id, { link, device, result });
      return result.finally(() => {
        if (reads.get(id)?.result === result) reads.delete(id);
      });
    },
    async logout(id, link, device) {
      if (!isToken(id) || !isToken(device)) return;
      // Calls arriving during logout must wait for it instead of joining a previous read.
      reads.delete(id);
      await ordered(id, async () => {
        // A draining deployment may update the row once while this instance signs out.
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = await load(id, link, device);
          if (!current) return;
          if (await store('delete', id, link, { expected_revision: current.revision })) {
            await revoke(current.session);
            return;
          }
        }
        throw new Error('Não foi possível confirmar o encerramento da sessão.');
      });
    },
  };
}
