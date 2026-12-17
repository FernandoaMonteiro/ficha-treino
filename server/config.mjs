export function configuration(env = process.env) {
  const renderProxy = env.TRAINING_PROXY === 'render';
  const origin = new URL(env.TRAINING_ORIGIN || (renderProxy && env.RENDER_EXTERNAL_URL) || 'http://127.0.0.1:8010');
  const supabase = new URL(env.TRAINING_SUPABASE_URL || 'http://127.0.0.1:54321');
  const development = origin.protocol === 'http:' && origin.hostname === '127.0.0.1';
  const localSupabase = supabase.protocol === 'http:' && supabase.hostname === '127.0.0.1';
  if ((!development && origin.protocol !== 'https:') || (!localSupabase && supabase.protocol !== 'https:')
    || (!development && localSupabase) || (development && !localSupabase)
    || [origin, supabase].some(url => url.pathname !== '/' || url.search || url.hash || url.username || url.password)) {
    throw new Error('Use origens HTTPS em produção ou loopback HTTP com a stack local.');
  }
  const publicKey = env.TRAINING_PUBLIC_KEY || '';
  const serviceKey = env.TRAINING_SERVICE_KEY || '';
  if (!/^sb_publishable_[\w-]+$/.test(publicKey) ||
      !/^sb_secret_[\w-]+$|^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(serviceKey) || publicKey === serviceKey) {
    throw new Error('Configure a chave publicável e a credencial do servidor em variáveis separadas.');
  }
  if (serviceKey.startsWith('eyJ')) {
    try {
      const claims = JSON.parse(Buffer.from(serviceKey.split('.')[1], 'base64url').toString());
      if (claims.role !== 'service_role') throw new Error('Papel inválido.');
    } catch {
      throw new Error('A credencial legada deve pertencer ao papel service_role.');
    }
  }
  const port = Number((renderProxy ? env.PORT : env.TRAINING_PORT || env.PORT) || origin.port || (development ? 8010 : 8080));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (development && Number(origin.port) !== port)) {
    throw new Error('Porta HTTP inválida para a origem configurada.');
  }
  const bind = env.TRAINING_BIND || '127.0.0.1';
  if (bind !== '127.0.0.1' && (bind !== '0.0.0.0' || development)) {
    throw new Error('Use loopback ou habilite a interface do contêiner atrás do HTTPS gerenciado.');
  }
  const encodedKey = env.TRAINING_SESSION_KEY || '';
  if ((bind === '0.0.0.0' || encodedKey) && !/^[A-Za-z0-9_-]{43}$/.test(encodedKey)) {
    throw new Error('Configure TRAINING_SESSION_KEY com 32 bytes aleatórios codificados em base64url.');
  }
  const koyebProxy = env.TRAINING_PROXY === 'koyeb';
  if (renderProxy && (env.RENDER !== 'true' || bind !== '0.0.0.0' ||
    !origin.hostname.endsWith('.onrender.com') || origin.origin !== env.RENDER_EXTERNAL_URL || !env.PORT)) {
    throw new Error('Use a origem e a porta fornecidas pelo ingresso público do Render.');
  }
  if (env.TRAINING_PROXY && !renderProxy && (!koyebProxy || bind !== '0.0.0.0' || !origin.hostname.endsWith('.koyeb.app'))) {
    throw new Error('Configuração de proxy incompatível com a origem.');
  }
  const studentAccounts = env.TRAINING_ENABLE_STUDENT_ACCOUNTS === '1';
  if (studentAccounts && !encodedKey) throw new Error('O acesso por conta requer a chave de sessões do servidor.');
  const studentGoogle = studentAccounts && env.TRAINING_ENABLE_STUDENT_GOOGLE === '1';
  const googleClientId = env.TRAINING_GOOGLE_CLIENT_ID;
  const googleClientSecret = env.TRAINING_GOOGLE_CLIENT_SECRET;
  if (studentGoogle && (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(googleClientId || '') || !googleClientSecret)) {
    throw new Error('Configure o cliente OAuth Web do Google no ambiente privado do servidor.');
  }
  return { origin: origin.origin, host: origin.host, supabaseUrl: supabase.origin,
    publicKey, serviceKey, port, bind, development, koyebProxy, renderProxy,
    trainingEditor: development || env.TRAINING_ENABLE_EDITOR === '1',
    studentAccounts, studentGoogle, googleClientId, googleClientSecret,
    adminGoogle: env.TRAINING_ENABLE_ADMIN_GOOGLE === '1',
    studentApple: studentAccounts && env.TRAINING_ENABLE_STUDENT_APPLE === '1',
    offline: Boolean(encodedKey) && (development || env.TRAINING_ENABLE_OFFLINE === '1'),
    sessionKey: encodedKey ? Buffer.from(encodedKey, 'base64url') : null };
}
