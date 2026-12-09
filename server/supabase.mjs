export class UpstreamError extends Error {
  constructor(status, code) {
    super('Supabase recusou a operação');
    this.status = status;
    this.code = code;
  }
}

export function createSupabase(config) {
  async function call(path, { method = 'GET', body, token, privileged = false } = {}) {
    const key = privileged ? config.serviceKey : config.publicKey;
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (token || key.split('.').length === 3) headers.Authorization = 'Bearer ' + (token || key);
    const response = await fetch(new URL(path, config.supabaseUrl), {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(8000),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new UpstreamError(response.status, value?.error_code ?? value?.code);
    return value;
  }
  const rpc = (name, args, options) => call('/rest/v1/rpc/' + name, {
    ...options, method: 'POST', body: args,
  });
  return { call, rpc };
}
