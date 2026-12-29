/* MedScript silent Drive backup helper (Cloudflare Worker).
   The doctor allows Google Drive once. This worker keeps the long-lived Google "refresh token" (encrypted, in KV)
   and hands the app a fresh 1-hour access token whenever the app asks, so a daily backup needs no tap.
   Scope is only drive.appdata: the hidden app folder in the doctor's OWN Drive. No patient data ever reaches this worker.
   Secrets / bindings (set in Cloudflare, never in code):
     GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   OAuth client (Web application) from Google Cloud Console
     STATE_SECRET                             any long random string (signs the consent state and encrypts the stored token)
     DRIVE_KV                                 a KV namespace binding
   Every call except /callback carries the doctor's Firebase ID token (project orthovault02) as "Authorization: Bearer ...". */
const PROJECT = 'orthovault02';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const ORIGINS = ['https://app.medscript.co.in'];
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

const okOrigin = (o) => !!o && (ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o));
const cors = (req) => { const o = req.headers.get('origin'); return okOrigin(o) ? { 'access-control-allow-origin': o, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'origin' } : {}; };
const json = (req, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(req) } });

let jwks = null, jwksAt = 0;
async function keyFor(kid) {
  if (!jwks || Date.now() - jwksAt > 3600000 || !jwks.keys.some((k) => k.kid === kid)) {
    const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'); if (!r.ok) throw new Error('jwks');
    jwks = await r.json(); jwksAt = Date.now();
  }
  const jwk = jwks.keys.find((k) => k.kid === kid); if (!jwk) throw new Error('kid');
  return crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}
/** returns { uid, email } for a valid Firebase ID token of this project, else null */
export async function verifyIdToken(token) {
  try {
    const [h, p, s] = String(token || '').split('.'); if (!s) return null;
    const head = JSON.parse(new TextDecoder().decode(unb64u(h))); const pl = JSON.parse(new TextDecoder().decode(unb64u(p)));
    if (head.alg !== 'RS256') return null;
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', await keyFor(head.kid), unb64u(s), enc.encode(h + '.' + p)))) return null;
    const now = Math.floor(Date.now() / 1000);
    if (pl.aud !== PROJECT || pl.iss !== 'https://securetoken.google.com/' + PROJECT || !pl.sub || pl.exp < now || pl.iat > now + 300) return null;
    return { uid: String(pl.sub), email: String(pl.email || '') };
  } catch { return null; }
}
const hmacKey = (env) => crypto.subtle.importKey('raw', enc.encode(env.STATE_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const signState = async (env, obj) => { const p = b64u(enc.encode(JSON.stringify(obj))); return p + '.' + b64u(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(p))); };
async function readState(env, st) {
  const [p, s] = String(st || '').split('.'); if (!s) return null;
  if (!(await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(s), enc.encode(p)))) return null;
  const o = JSON.parse(new TextDecoder().decode(unb64u(p))); return Date.now() - o.ts < 600000 ? o : null;
}
const aesKey = async (env) => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode(env.STATE_SECRET + ':enc')), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(env, text) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(text)); return b64u(iv) + '.' + b64u(ct); }
async function open(env, v) { const [iv, ct] = v.split('.'); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, await aesKey(env), unb64u(ct))); }
const form = (o) => new URLSearchParams(o).toString();
const page = (msg, origin, ok) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:32px;text-align:center"><h2>${msg}</h2><p>You can close this window.</p><script>try{window.opener&&window.opener.postMessage({medscriptDrive:${ok ? "'connected'" : "'failed'"}},${JSON.stringify(origin || '*')})}catch(e){};${ok ? 'setTimeout(function(){window.close()},1200)' : ''}</script>`, { status: ok ? 200 : 400, headers: { 'content-type': 'text/html; charset=utf-8' } });

export async function handle(req, env) {
  const url = new URL(req.url); const path = url.pathname.replace(/\/+$/, '');
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (!okOrigin(req.headers.get('origin')) && path !== '/callback' && path !== '') return json(req, { error: 'origin' }, 403);
  const redirect = url.origin + '/callback';

  if (path === '/callback') {
    const st = await readState(env, url.searchParams.get('state')); const code = url.searchParams.get('code');
    if (!st || !code) return page('Could not connect Google Drive', st && st.origin, false);
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirect, grant_type: 'authorization_code' }) });
    const t = await r.json().catch(() => null);
    if (!r.ok || !t) { const id = String(env.GOOGLE_CLIENT_ID || ''), sec = String(env.GOOGLE_CLIENT_SECRET || '');
      const dbg = ' [id: ' + id.length + ' chars, ends ' + id.trim().slice(-26).replace(/[<>&]/g, '') + (id !== id.trim() ? ', HAS SPACE' : '') + '; secret: ' + sec.length + ' chars, ' + (sec.startsWith('GOCSPX-') ? 'starts GOCSPX-' : 'does NOT start GOCSPX-') + (sec !== sec.trim() ? ', HAS SPACE' : '') + ']';
      return page('Google rejected the sign-in: ' + String((t && (t.error + (t.error_description ? ' - ' + t.error_description : ''))) || r.status).replace(/[<>&]/g, '') + dbg, st.origin, false); }
    if (!t.refresh_token) return page('Google did not return a long-lived permission. Remove MedScript at myaccount.google.com/permissions and try again.', st.origin, false);
    if (!String(t.scope || '').includes('drive.appdata')) return page('Google did not give permission. Please try again and tick the Drive box.', st.origin, false);
    await env.DRIVE_KV.put('rt:' + st.uid, await seal(env, t.refresh_token));
    return page('Google Drive connected', st.origin, true);
  }
  if (path === '') return new Response('MedScript Drive helper', { status: 200 });

  const who = await verifyIdToken((req.headers.get('authorization') || '').replace(/^Bearer /i, ''));
  if (!who) return json(req, { error: 'sign-in' }, 401);

  if (path === '/status') return json(req, { connected: !!(await env.DRIVE_KV.get('rt:' + who.uid)) });
  if (path === '/start' && req.method === 'POST') {
    const origin = req.headers.get('origin');
    const state = await signState(env, { uid: who.uid, ts: Date.now(), origin });
    const q = form({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state, ...(who.email ? { login_hint: who.email } : {}) });
    return json(req, { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + q });
  }
  if (path === '/token' && req.method === 'POST') {
    const sealed = await env.DRIVE_KV.get('rt:' + who.uid); if (!sealed) return json(req, { error: 'not_connected' }, 404);
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: await open(env, sealed), grant_type: 'refresh_token' }) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); if (e.error === 'invalid_grant') { await env.DRIVE_KV.delete('rt:' + who.uid); return json(req, { error: 'not_connected' }, 404); } return json(req, { error: 'google' }, 502); }
    const t = await r.json(); return json(req, { access_token: t.access_token, expires_in: t.expires_in || 3600 });
  }
  if (path === '/disconnect' && req.method === 'POST') {
    const sealed = await env.DRIVE_KV.get('rt:' + who.uid);
    if (sealed) { try { await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: await open(env, sealed) }) }); } catch { /* revoke is best effort */ } await env.DRIVE_KV.delete('rt:' + who.uid); }
    return json(req, { ok: true });
  }
  return json(req, { error: 'not found' }, 404);
}
export default { fetch: (req, env) => handle(req, env).catch(() => new Response('error', { status: 500 })) };
