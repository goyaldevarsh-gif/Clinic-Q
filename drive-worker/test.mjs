import { generateKeyPairSync, sign, createPublicKey } from 'node:crypto';
import { handle } from './worker.js';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const idTok = (uid, over = {}) => { const now = Math.floor(Date.now() / 1000); const h = b({ alg: 'RS256', kid: 'k1', typ: 'JWT' }); const p = b({ aud: 'orthovault02', iss: 'https://securetoken.google.com/orthovault02', sub: uid, email: uid + '@x.in', iat: now - 5, exp: now + 3000, ...over }); return h + '.' + p + '.' + sign('RSA-SHA256', Buffer.from(h + '.' + p), privateKey).toString('base64url'); };
const kv = new Map(); const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
const env = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', STATE_SECRET: 'long-random-secret', DRIVE_KV: KV };
let google = { refresh: 'RT1', scope: 'https://www.googleapis.com/auth/drive.appdata', grantOk: true }; const revoked = [];
globalThis.fetch = async (url, o = {}) => {
  url = String(url);
  if (url.includes('/jwk/')) return new Response(JSON.stringify({ keys: [jwk] }));
  if (url.includes('/revoke')) { revoked.push(o.body); return new Response('{}'); }
  if (url.includes('oauth2.googleapis.com/token')) {
    const p = new URLSearchParams(o.body);
    if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'good' ? new Response(JSON.stringify({ refresh_token: google.refresh, scope: google.scope, access_token: 'a' })) : new Response('{}', { status: 400 });
    if (!google.grantOk) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    return new Response(JSON.stringify({ access_token: 'ACCESS-' + p.get('refresh_token'), expires_in: 3599 }));
  }
  throw new Error('unexpected ' + url);
};
const O = 'https://app.medscript.co.in';
const call = (path, { method = 'POST', tok, origin = O } = {}) => handle(new Request('https://w.example' + path, { method, headers: { ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(origin ? { origin } : {}) } }), env);
const eq = (a, c, n) => { if (a !== c) { console.log('FAIL', n, a, c); process.exit(1); } else console.log('ok', n); };
eq((await call('/token')).status, 401, 'no sign-in rejected');
eq((await call('/token', { tok: idTok('d1', { aud: 'other' }) })).status, 401, 'wrong project rejected');
eq((await call('/token', { tok: idTok('d1', { exp: 1 }) })).status, 401, 'expired rejected');
eq((await call('/token', { tok: idTok('d1'), origin: 'https://evil.example' })).status, 403, 'other website rejected');
eq((await (await call('/status', { method: 'GET', tok: idTok('d1') })).json()).connected, false, 'not connected at first');
eq((await call('/token', { tok: idTok('d1') })).status, 404, 'token before connect = not_connected');
const s = await (await call('/start', { tok: idTok('d1') })).json();
const u = new URL(s.url); eq(u.searchParams.get('access_type'), 'offline', 'asks for offline access'); eq(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.appdata', 'only the hidden app folder');
const state = u.searchParams.get('state');
eq((await call('/callback?code=good&state=bad.bad', { method: 'GET', origin: null })).status, 400, 'forged state rejected');
eq((await call('/callback?code=good&state=' + encodeURIComponent(state), { method: 'GET', origin: null })).status, 200, 'callback stores token');
eq((kv.get('rt:d1') || '').includes('RT1'), false, 'refresh token is encrypted at rest');
eq((await (await call('/status', { method: 'GET', tok: idTok('d1') })).json()).connected, true, 'connected');
eq((await (await call('/token', { tok: idTok('d1') })).json()).access_token, 'ACCESS-RT1', 'fresh access token');
eq((await call('/token', { tok: idTok('d2') })).status, 404, 'another doctor has no token');
google.grantOk = false; eq((await call('/token', { tok: idTok('d1') })).status, 404, 'revoked grant is cleared'); eq(kv.has('rt:d1'), false, 'stored token deleted'); google.grantOk = true;
google.scope = 'email'; eq((await call('/callback?code=good&state=' + encodeURIComponent(state), { method: 'GET', origin: null })).status, 400, 'drive box not ticked rejected'); google.scope = 'https://www.googleapis.com/auth/drive.appdata';
await call('/callback?code=good&state=' + encodeURIComponent(state), { method: 'GET', origin: null });
await call('/disconnect', { tok: idTok('d1') }); eq(kv.has('rt:d1'), false, 'disconnect deletes'); eq(revoked.length, 1, 'disconnect revokes at Google');
console.log('all ok');
