import { createHash } from 'node:crypto';
import { randomToken } from './session.mjs';

const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const userEndpoint = 'https://openidconnect.googleapis.com/v1/userinfo';
const hash = (value, encoding) => createHash('sha256').update(value).digest(encoding);

export function googleAuthorization(config) {
  const verifier = randomToken(48);
  const state = randomToken();
  const nonce = randomToken();
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id:config.googleClientId, redirect_uri:config.origin+'/conta/google/retorno',
    response_type:'code', scope:'openid email', prompt:'select_account',
    state, nonce:hash(nonce,'hex'), code_challenge:hash(verifier,'base64url'), code_challenge_method:'S256',
  }).toString();
  return {authorize:url.href, verifier, state, nonce};
}

export async function googleIdentity(config, saved, code) {
  const response = await fetch(tokenEndpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    body:new URLSearchParams({code,code_verifier:saved.verifier,grant_type:'authorization_code',
      client_id:config.googleClientId,client_secret:config.googleClientSecret,
      redirect_uri:config.origin+'/conta/google/retorno'}),
  });
  if (!response.ok) throw new Error('Google recusou o código.');
  const received = await response.json();
  if (!received.id_token || !received.access_token) throw new Error('Identidade indisponível.');
  const claims = JSON.parse(Buffer.from(received.id_token.split('.')[1],'base64url').toString());
  if (!['https://accounts.google.com','accounts.google.com'].includes(claims.iss) ||
    claims.aud!==config.googleClientId || claims.nonce!==hash(saved.nonce,'hex') ||
    !Number.isFinite(claims.exp) || claims.exp*1000<=Date.now() || claims.email_verified!==true) {
    throw new Error('Identidade inesperada.');
  }
  // As duas respostas chegam diretamente do Google por HTTPS. O Supabase verifica
  // também a assinatura e o nonce do ID token antes de abrir a sessão.
  const userResponse = await fetch(userEndpoint,{
    headers:{Authorization:'Bearer '+received.access_token},redirect:'error',signal:AbortSignal.timeout(8000),
  });
  if (!userResponse.ok) throw new Error('Identidade indisponível.');
  const user = await userResponse.json();
  if (user.email_verified!==true || !user.sub || user.sub!==claims.sub || user.email!==claims.email) {
    throw new Error('Identidade inesperada.');
  }
  return {email:user.email,subject:user.sub,idToken:received.id_token,accessToken:received.access_token};
}
