import { generateKeyPairSync, createHmac } from 'node:crypto';
import { handle } from './worker.js';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { client_email: 'x@y.iam.gserviceaccount.com', project_id: 'demo', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const env = { RAZORPAY_WEBHOOK_SECRET: 'sek', FIREBASE_SA: JSON.stringify(sa) };
let db = {}, failLicence = false;
globalThis.fetch = async (url, o = {}) => {
  url = String(url); const m = (o.method || 'GET');
  if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 't' }));
  if (url.includes('/payments?documentId=')) { const id = decodeURIComponent(url.split('documentId=')[1]); if (db['p/' + id]) return new Response('{}', { status: 409 }); db['p/' + id] = 1; return new Response('{}'); }
  if (url.includes('/payments/') && m === 'DELETE') { delete db['p/' + decodeURIComponent(url.split('/payments/')[1])]; return new Response('{}'); }
  if (url.includes('/licenses/')) {
    const id = decodeURIComponent(url.split('/licenses/')[1].split('?')[0]);
    if (m === 'GET') return db['l/' + id] ? new Response(JSON.stringify({ fields: { until: { integerValue: String(db['l/' + id]) } } })) : new Response('{}', { status: 404 });
    if (failLicence) return new Response('x', { status: 500 });
    db['l/' + id] = Number(JSON.parse(o.body).fields.until.integerValue); return new Response('{}');
  }
  throw new Error('unexpected ' + url);
};
const call = (payload, sig) => { const body = JSON.stringify(payload); return handle(new Request('https://x', { method: 'POST', body, headers: { 'x-razorpay-signature': sig ?? createHmac('sha256', 'sek').update(body).digest('hex') } }), env); };
const ev = (id, amount, email = 'Doc@X.in') => ({ event: 'payment.captured', payload: { payment: { entity: { id, amount, email } } } });
const eq = (a, b, n) => { if (a !== b) { console.log('FAIL', n, a, b); process.exit(1); } else console.log('ok', n); };
const DAY = 86400000;
eq((await call(ev('p1', 29900), 'bad')).status, 401, 'bad signature rejected');
eq((await call({ event: 'payment.failed' })).status, 200, 'other events ignored');
eq((await call(ev('p1', 29900))).status, 200, 'monthly paid');
const u1 = db['l/doc@x.in']; eq(Math.abs(u1 - (Date.now() + 31 * DAY)) < 5000, true, 'monthly = 31 days, email lowercased');
eq((await call(ev('p1', 29900))).status, 200, 'retry accepted'); eq(db['l/doc@x.in'], u1, 'retry does not extend twice');
await call(ev('p2', 29900)); eq(Math.abs(db['l/doc@x.in'] - (u1 + 31 * DAY)) < 5000, true, 'renewal stacks on remaining time');
await call(ev('p3', 299900, 'y@x.in')); eq(Math.abs(db['l/y@x.in'] - (Date.now() + 366 * DAY)) < 5000, true, 'yearly = 366 days');
db['l/free@x.in'] = 4102444800000; await call(ev('p4', 29900, 'free@x.in')); eq(db['l/free@x.in'], 4102444800000, 'free forever is not shortened');
await call(ev('p5', 12345, 'odd@x.in')); eq(db['l/odd@x.in'], undefined, 'unknown amount gives no licence');
failLicence = true; eq((await call(ev('p6', 29900, 'z@x.in'))).status, 500, 'write failure returns 500'); failLicence = false;
eq((await call(ev('p6', 29900, 'z@x.in'))).status, 200, 'retry after failure completes'); eq(db['l/z@x.in'] > Date.now(), true, 'licence written on retry');
console.log('ALL PASSED');
