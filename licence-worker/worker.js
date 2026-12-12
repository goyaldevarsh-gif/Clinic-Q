/* MedScript payment receiver (Cloudflare Worker).
   Razorpay calls this after every payment. It checks the signature, then writes a licence for the payer's email
   into Firestore (project clinic-q-e9460, collection "licenses"). Runs with a Firebase service account, so it
   bypasses the security rules. Secrets (set in Cloudflare, never in code):
     RAZORPAY_WEBHOOK_SECRET  the secret you typed when creating the webhook in Razorpay
     FIREBASE_SA              the whole service-account JSON from Firebase (Project settings > Service accounts)
   Plans are told apart by the amount paid. */
const PLANS = { 29900: { plan: 'monthly', days: 31 }, 299900: { plan: 'yearly', days: 366 } };
const DAY = 86400000;
const FOREVER = 4000000000000; // any "until" at or past this counts as free forever

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function verifySignature(body, signature, secret) {
  if (!signature || !secret) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  if (mac.length !== signature.length) return false;
  let d = 0; for (let i = 0; i < mac.length; i++) d |= mac.charCodeAt(i) ^ signature.charCodeAt(i);
  return d === 0;
}

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claim = b64url(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + claim)));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + claim + '.' + sig });
  if (!r.ok) throw new Error('token ' + r.status);
  return (await r.json()).access_token;
}

const fv = (o) => { const f = {}; for (const [k, v] of Object.entries(o)) f[k] = typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) }; return { fields: f }; };

export async function handle(req, env) {
  const body = await req.text();
  if (!(await verifySignature(body, req.headers.get('x-razorpay-signature'), env.RAZORPAY_WEBHOOK_SECRET))) return new Response('bad signature', { status: 401 });
  let ev; try { ev = JSON.parse(body); } catch { return new Response('bad json', { status: 400 }); }
  if (ev.event !== 'payment.captured') return new Response('ignored', { status: 200 });
  const p = ev.payload && ev.payload.payment && ev.payload.payment.entity;
  const email = String((p && p.email) || '').trim().toLowerCase();
  const plan = p && PLANS[p.amount];
  if (!p || !p.id || !email) return new Response('no payment', { status: 200 });

  const sa = JSON.parse(env.FIREBASE_SA);
  const base = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`;
  const auth = { authorization: 'Bearer ' + (await accessToken(sa)), 'content-type': 'application/json' };

  // one record per payment id: a retry of the same webhook must not extend the licence twice
  const mark = await fetch(`${base}/payments?documentId=${encodeURIComponent(p.id)}`, { method: 'POST', headers: auth, body: JSON.stringify(fv({ email, amount: p.amount, plan: plan ? plan.plan : 'unmatched', at: Date.now() })) });
  if (mark.status === 409) return new Response('already done', { status: 200 });
  if (!mark.ok) return new Response('store failed', { status: 500 }); // Razorpay will retry
  if (!plan) return new Response('amount not a plan', { status: 200 });

  const ref = `${base}/licenses/${encodeURIComponent(email)}`;
  let until = 0;
  const cur = await fetch(ref, { headers: auth });
  if (cur.ok) { const d = await cur.json(); until = Number(d.fields && d.fields.until && d.fields.until.integerValue) || 0; }
  const start = Math.max(Date.now(), until);
  const next = until >= FOREVER ? until : start + plan.days * DAY;
  const w = await fetch(`${ref}?updateMask.fieldPaths=email&updateMask.fieldPaths=plan&updateMask.fieldPaths=until&updateMask.fieldPaths=source&updateMask.fieldPaths=paymentId&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH', headers: auth, body: JSON.stringify(fv({ email, plan: until >= FOREVER ? 'free' : plan.plan, until: next, source: 'razorpay', paymentId: p.id, updatedAt: Date.now() })),
  });
  if (!w.ok) { await fetch(`${base}/payments/${encodeURIComponent(p.id)}`, { method: 'DELETE', headers: auth }); return new Response('licence failed', { status: 500 }); } // undo the mark so Razorpay's retry can finish the job
  return new Response('ok', { status: 200 });
}

export default { fetch: (req, env) => (req.method === 'POST' ? handle(req, env) : new Response('MedScript payment receiver', { status: 200 })) };
