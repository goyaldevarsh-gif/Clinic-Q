import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, query, where, setDoc, updateDoc, writeBatch, deleteDoc } from 'firebase/firestore';
import { readFileSync } from 'node:fs';

let env: RulesTestEnvironment;
const C = 'mittal', D = 'dr1', DATE = '2026-12-01', DAY = `${D}_${DATE}`;
const A = '9829012345', B = '9876543210';

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-cq', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
});
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'clinics', C), { name: 'Mittal', caps: { [D]: 2 } });
    await setDoc(doc(db, 'clinics', 'other'), { name: 'Other', caps: {} });
    await setDoc(doc(db, 'staff', 'staffMittal'), { clinicId: C });
    await setDoc(doc(db, 'staff', 'staffOther'), { clinicId: 'other' });
  });
});

const patient = (p: string) => env.authenticatedContext(`u${p}`, { phone_number: `+91${p}` }).firestore();
const staff = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@x.in` }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

const apptData = (phone: string, over: Record<string, unknown> = {}) => ({ clinicId: C, doctorId: D, date: DATE, time: '16:00', type: 'OPD', memberId: 'm1', name: 'Amit', age: '34', phone, token: 1, status: 'waiting', createdAt: 1, ...over });

/** the booking batch the app performs */
async function book(db: ReturnType<typeof patient>, phone: string, id: string, over: Record<string, unknown> = {}, last = 0, slotCount = 0) {
  const b = writeBatch(db);
  const a = apptData(phone, { token: last + 1, ...over });
  b.set(doc(db, 'clinics', C, 'days', DAY), { last: last + 1, slots: { [String(a.time)]: slotCount + 1 } });
  b.set(doc(db, 'clinics', C, 'days', DAY, 'people', `${phone}_${a.memberId}`), { apptId: id });
  b.set(doc(db, 'clinics', C, 'appts', id), a);
  return b.commit();
}
const seed = async (phone: string, id: string, over: Record<string, unknown> = {}) => env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'clinics', C, 'days', DAY), { last: 1, slots: { '16:00': 1 } });
  await setDoc(doc(db, 'clinics', C, 'days', DAY, 'people', `${phone}_m1`), { apptId: id });
  await setDoc(doc(db, 'clinics', C, 'appts', id), apptData(phone, over));
});

describe('public data', () => {
  it('anyone can read a clinic and its counters', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'clinics', C)));
    await assertSucceeds(getDoc(doc(anon(), 'clinics', C, 'days', DAY)));
  });
  it('patients cannot edit a clinic', async () => { await assertFails(setDoc(doc(patient(A), 'clinics', C), { name: 'Hacked' })); });
  it('staff can edit only their own clinic', async () => {
    await assertSucceeds(setDoc(doc(staff('staffMittal'), 'clinics', C), { name: 'Mittal 2', caps: { [D]: 3 } }));
    await assertFails(setDoc(doc(staff('staffMittal'), 'clinics', 'other'), { name: 'x' }));
  });
  it('nobody can make themselves staff', async () => {
    await assertFails(setDoc(doc(patient(A), 'staff', `u${A}`), { clinicId: C }));
    await assertFails(setDoc(doc(staff('rando'), 'staff', 'rando'), { clinicId: C }));
  });
});

describe('booking', () => {
  it('a signed-in patient can book on their own number', async () => { await assertSucceeds(book(patient(A), A, 'a1')); });
  it('signed-out users cannot book', async () => { await assertFails(book(anon(), A, 'a1')); });
  it('cannot book on someone else\'s number', async () => { await assertFails(book(patient(A), B, 'a1')); });
  it('the token must be the next one (no duplicates)', async () => {
    await seed(B, 'b1');
    await assertFails(book(patient(A), A, 'a1', { token: 1 }, 1, 1)); // batch bumps last to 2 but appt claims token 1
  });
  it('second booking gets token 2', async () => {
    await seed(B, 'b1');
    await assertSucceeds(book(patient(A), A, 'a2', { time: '16:00' }, 1, 1));
  });
  it('cannot go over slot capacity (cap = 2)', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'clinics', C, 'days', DAY), { last: 2, slots: { '16:00': 2 } }); });
    await assertFails(book(patient(A), A, 'a3', {}, 2, 2));
  });
  it('an appointment without its people entry is rejected', async () => {
    const db = patient(A); const b = writeBatch(db);
    b.set(doc(db, 'clinics', C, 'days', DAY), { last: 1, slots: { '16:00': 1 } });
    b.set(doc(db, 'clinics', C, 'appts', 'a1'), apptData(A));
    await assertFails(b.commit());
  });
  it('a patient cannot write a people entry for another number', async () => {
    await assertFails(setDoc(doc(patient(A), 'clinics', C, 'days', DAY, 'people', `${B}_m1`), { apptId: 'x' }));
  });
  it('a patient cannot rewrite counters wildly', async () => {
    await assertFails(setDoc(doc(patient(A), 'clinics', C, 'days', DAY), { last: 50, slots: {} }));
    await assertFails(setDoc(doc(patient(A), 'clinics', C, 'days', DAY), { last: 1, slots: {}, extra: 1 }));
  });
  it('a booking must start as waiting', async () => { await assertFails(book(patient(A), A, 'a1', { status: 'seen' })); });
  it('staff can add a walk-in without a phone', async () => {
    const db = staff('staffMittal'); const b = writeBatch(db);
    b.set(doc(db, 'clinics', C, 'days', DAY), { last: 1, slots: {} });
    b.set(doc(db, 'clinics', C, 'appts', 'w1'), (({ memberId, ...r }) => r)(apptData('', { walkIn: true })));
    await assertSucceeds(b.commit());
  });
  it('staff of another clinic cannot add appointments here', async () => {
    const db = staff('staffOther'); const b = writeBatch(db);
    b.set(doc(db, 'clinics', C, 'days', DAY), { last: 1, slots: {} });
    b.set(doc(db, 'clinics', C, 'appts', 'w1'), apptData('', { walkIn: true }));
    await assertFails(b.commit());
  });
});

describe('live queue list', () => {
  it('public read, only own staff write', async () => {
    await assertSucceeds(setDoc(doc(staff('staffMittal'), 'clinics', C, 'live', DAY), { arrived: [] }));
    await assertSucceeds(getDoc(doc(anon(), 'clinics', C, 'live', DAY)));
    await assertFails(setDoc(doc(patient(A), 'clinics', C, 'live', DAY), { arrived: [] }));
    await assertFails(setDoc(doc(staff('staffOther'), 'clinics', C, 'live', DAY), { arrived: [] }));
  });
});

describe('shared records', () => {
  const rec = { clinicId: C, phone: A, name: 'Amit', title: 'Prescription', body: 'x', date: DATE, doctorName: 'Dr', createdAt: 1 };
  beforeEach(async () => { await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'clinics', C, 'records', 'r1'), rec); }); });
  it('hidden while the clinic has sharing off', async () => { await assertFails(getDoc(doc(patient(A), 'clinics', C, 'records', 'r1'))); });
  it('visible to the owner only once sharing is on', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'clinics', C), { name: 'Mittal', caps: {}, shareRecords: true }); });
    await assertSucceeds(getDoc(doc(patient(A), 'clinics', C, 'records', 'r1')));
    await assertFails(getDoc(doc(patient(B), 'clinics', C, 'records', 'r1')));
    await assertFails(getDoc(doc(anon(), 'clinics', C, 'records', 'r1')));
  });
  it('only own clinic staff can publish', async () => {
    await assertSucceeds(setDoc(doc(staff('staffMittal'), 'clinics', C, 'records', 'r2'), rec));
    await assertFails(setDoc(doc(staff('staffOther'), 'clinics', C, 'records', 'r3'), rec));
    await assertFails(setDoc(doc(patient(A), 'clinics', C, 'records', 'r4'), rec));
  });
});

describe('privacy of appointments', () => {
  beforeEach(async () => { await seed(A, 'a1'); });
  it('owner reads own appointment', async () => { await assertSucceeds(getDoc(doc(patient(A), 'clinics', C, 'appts', 'a1'))); });
  it('another patient cannot read it', async () => { await assertFails(getDoc(doc(patient(B), 'clinics', C, 'appts', 'a1'))); });
  it('signed-out cannot read it', async () => { await assertFails(getDoc(doc(anon(), 'clinics', C, 'appts', 'a1'))); });
  it('a patient can query only their own number', async () => {
    await assertSucceeds(getDocs(query(collection(patient(A), 'clinics', C, 'appts'), where('phone', '==', A))));
    await assertFails(getDocs(query(collection(patient(B), 'clinics', C, 'appts'), where('phone', '==', A))));
    await assertFails(getDocs(collection(patient(B), 'clinics', C, 'appts')));
  });
  it('own clinic staff reads, other clinic staff cannot', async () => {
    await assertSucceeds(getDocs(query(collection(staff('staffMittal'), 'clinics', C, 'appts'))));
    await assertFails(getDocs(query(collection(staff('staffOther'), 'clinics', C, 'appts'))));
  });
  it('people entries of others are unreadable', async () => {
    await assertSucceeds(getDoc(doc(patient(A), 'clinics', C, 'days', DAY, 'people', `${A}_m1`)));
    await assertFails(getDoc(doc(patient(B), 'clinics', C, 'days', DAY, 'people', `${A}_m1`)));
  });
  it('family members are private to the number', async () => {
    await assertSucceeds(setDoc(doc(patient(A), 'patients', A, 'members', 'm1'), { name: 'Amit' }));
    await assertFails(getDoc(doc(patient(B), 'patients', A, 'members', 'm1')));
  });
});

describe('changing appointments', () => {
  beforeEach(async () => { await seed(A, 'a1'); });
  it('owner can cancel', async () => { await assertSucceeds(updateDoc(doc(patient(A), 'clinics', C, 'appts', 'a1'), { status: 'cancelled', cancelledBy: 'patient' })); });
  it('owner cannot mark seen or change other fields', async () => {
    await assertFails(updateDoc(doc(patient(A), 'clinics', C, 'appts', 'a1'), { status: 'seen' }));
    await assertFails(updateDoc(doc(patient(A), 'clinics', C, 'appts', 'a1'), { status: 'cancelled', cancelledBy: 'patient', token: 99 }));
  });
  it('another patient cannot cancel it', async () => { await assertFails(updateDoc(doc(patient(B), 'clinics', C, 'appts', 'a1'), { status: 'cancelled', cancelledBy: 'patient' })); });
  it('own clinic staff can mark seen / arrived; other staff cannot', async () => {
    await assertSucceeds(updateDoc(doc(staff('staffMittal'), 'clinics', C, 'appts', 'a1'), { status: 'seen' }));
    await assertSucceeds(updateDoc(doc(staff('staffMittal'), 'clinics', C, 'appts', 'a1'), { arrivedAt: 5 }));
    await assertFails(updateDoc(doc(staff('staffOther'), 'clinics', C, 'appts', 'a1'), { status: 'seen' }));
  });
  it('nobody can delete an appointment', async () => {
    await assertFails(deleteDoc(doc(patient(A), 'clinics', C, 'appts', 'a1')));
    await assertFails(deleteDoc(doc(staff('staffMittal'), 'clinics', C, 'appts', 'a1')));
  });
});

describe('self-service sign-up (new doctor creates own clinic)', () => {
  const newDoc = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@x.in`, firebase: { sign_in_provider: 'password' } }).firestore();
  const clinicData = (uid: string, over: Record<string, unknown> = {}) => ({ name: 'New Clinic', area: '', city: 'Jaipur', ownerUid: uid, doctors: [{ id: 'd1', name: 'Doctor' }], ...over });
  const register = (db: ReturnType<typeof newDoc>, uid: string, cid = `c-${uid}`, over: Record<string, unknown> = {}) => {
    const b = writeBatch(db);
    b.set(doc(db, 'clinics', cid), clinicData(uid, over));
    b.set(doc(db, 'staff', uid), { clinicId: cid });
    return b.commit();
  };
  it('a new email account can create its own clinic and become its staff', async () => {
    await assertSucceeds(register(newDoc('newU'), 'newU'));
    await assertSucceeds(setDoc(doc(newDoc('newU'), 'clinics', 'c-newU'), clinicData('newU', { name: 'Renamed' })));
  });
  it('cannot claim an existing clinic', async () => {
    await assertFails(register(newDoc('evil'), 'evil', C));
    await assertFails(setDoc(doc(newDoc('evil'), 'staff', 'evil'), { clinicId: C }));
  });
  it('cannot claim another account\'s new clinic id', async () => {
    await assertFails(register(newDoc('evil'), 'evil', 'c-someoneElse'));
  });
  it('cannot register staff without creating the clinic in the same batch', async () => {
    await assertFails(setDoc(doc(newDoc('lone'), 'staff', 'lone'), { clinicId: 'c-lone' }));
  });
  it('cannot add extra fields to the staff document', async () => {
    const db = newDoc('x1'); const b = writeBatch(db);
    b.set(doc(db, 'clinics', 'c-x1'), clinicData('x1')); b.set(doc(db, 'staff', 'x1'), { clinicId: 'c-x1', admin: true });
    await assertFails(b.commit());
  });
  it('phone (patient) accounts cannot do it', async () => {
    await assertFails(register(patient(A) as never, `u${A}`));
  });
  it('cannot register twice or change the staff document afterwards', async () => {
    await assertSucceeds(register(newDoc('twice'), 'twice'));
    await assertFails(register(newDoc('twice'), 'twice'));
    await assertFails(setDoc(doc(newDoc('twice'), 'staff', 'twice'), { clinicId: C }));
  });
  it('existing staff cannot be hijacked', async () => {
    await assertFails(setDoc(doc(newDoc('evil2'), 'clinics', C), { name: 'x', ownerUid: 'evil2', doctors: [{ id: 'a' }] }));
  });
});

describe('licences', () => {
  const pw = (uid: string, email: string) => env.authenticatedContext(uid, { email, firebase: { sign_in_provider: 'password' } }).firestore();
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'admins', 'adminU'), { ok: true });
      await setDoc(doc(db, 'licenses', 'doc@x.in'), { email: 'doc@x.in', plan: 'monthly', until: 4102444800000 });
      await setDoc(doc(db, 'licenses', 'other@x.in'), { email: 'other@x.in', plan: 'yearly', until: 4102444800000 });
      await setDoc(doc(db, 'payments', 'pay_1'), { email: 'doc@x.in' });
    });
  });
  it('a doctor reads only their own licence', async () => {
    await assertSucceeds(getDoc(doc(pw('u1', 'doc@x.in'), 'licenses', 'doc@x.in')));
    await assertSucceeds(getDoc(doc(pw('u1', 'Doc@X.in'), 'licenses', 'doc@x.in')));
    await assertFails(getDoc(doc(pw('u1', 'doc@x.in'), 'licenses', 'other@x.in')));
    await assertFails(getDocs(collection(pw('u1', 'doc@x.in'), 'licenses')));
  });
  it('anonymous and phone users read nothing', async () => {
    await assertFails(getDoc(doc(anon(), 'licenses', 'doc@x.in')));
    await assertFails(getDoc(doc(patient(A), 'licenses', 'doc@x.in')));
  });
  it('a doctor cannot grant or extend their own licence', async () => {
    await assertFails(setDoc(doc(pw('u1', 'doc@x.in'), 'licenses', 'doc@x.in'), { email: 'doc@x.in', plan: 'free', until: 9999999999999 }));
    await assertFails(setDoc(doc(pw('u2', 'new@x.in'), 'licenses', 'new@x.in'), { email: 'new@x.in', plan: 'free', until: 9999999999999 }));
    await assertFails(deleteDoc(doc(pw('u1', 'doc@x.in'), 'licenses', 'doc@x.in')));
  });
  it('an admin reads, grants and revokes', async () => {
    const a = pw('adminU', 'admin@x.in');
    await assertSucceeds(getDocs(collection(a, 'licenses')));
    await assertSucceeds(setDoc(doc(a, 'licenses', 'friend@x.in'), { email: 'friend@x.in', plan: 'free', until: 4102444800000 }));
    await assertSucceeds(deleteDoc(doc(a, 'licenses', 'friend@x.in')));
    await assertSucceeds(getDoc(doc(a, 'payments', 'pay_1')));
  });
  it('the owner email is an admin without any document', async () => {
    await assertSucceeds(getDocs(collection(pw('ownerU', 'orthovault1@gmail.com'), 'licenses')));
    await assertSucceeds(setDoc(doc(pw('ownerU', 'orthovault1@gmail.com'), 'licenses', 'new@x.in'), { email: 'new@x.in', plan: 'free', until: 4102444800000 }));
    await assertFails(getDocs(collection(pw('u9', 'someone@x.in'), 'licenses')));
    await assertFails(getDocs(collection(env.authenticatedContext('u8', { email: 'orthovault1@gmail.com', firebase: { sign_in_provider: 'phone' } }).firestore(), 'licenses')));
  });
  it('nobody can make themselves admin or touch payments', async () => {
    await assertFails(setDoc(doc(pw('u1', 'doc@x.in'), 'admins', 'u1'), { ok: true }));
    await assertFails(setDoc(doc(pw('adminU', 'admin@x.in'), 'admins', 'u9'), { ok: true }));
    await assertFails(setDoc(doc(pw('u1', 'doc@x.in'), 'payments', 'pay_2'), { email: 'doc@x.in' }));
    await assertFails(getDoc(doc(pw('u1', 'doc@x.in'), 'payments', 'pay_1')));
  });
});

describe('requests without OTP', () => {
  const req = (id: string, extra: object = {}) => ({ id, name: 'Ramesh', age: '45', phone: '9829012345', when: 'Monday', reason: 'knee pain', createdAt: 1, status: 'new', ...extra });
  const open = async (on: boolean) => env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'clinics', C), { name: 'Mittal', caps: { [D]: 2 }, openRequests: on }); });
  it('open by default, closed only when the clinic switches it off', async () => {
    await assertSucceeds(setDoc(doc(anon(), 'clinics', C, 'requests', 'r1'), req('r1')));
    await open(false);
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r2'), req('r2')));
  });
  it('when switched on anyone can send a valid request', async () => {
    await open(true);
    await assertSucceeds(setDoc(doc(anon(), 'clinics', C, 'requests', 'r1'), req('r1')));
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r2'), req('r2', { phone: '12345' })));
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r3'), req('r3', { status: 'done' })));
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r4'), req('r4', { extra: 'x' })));
    await assertSucceeds(setDoc(doc(anon(), 'clinics', C, 'requests', 'r7'), req('r7', { doctorId: 'd1', date: '2027-01-05', time: '10:15' })));
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r8'), req('r8', { date: 'tomorrow' })));
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r9'), req('r9', { time: '10am' })));
    await assertFails(setDoc(doc(anon(), 'clinics', C, 'requests', 'r5'), req('r6')));
  });
  it('only the clinic reads and closes them; nobody deletes', async () => {
    await open(true); await assertSucceeds(setDoc(doc(anon(), 'clinics', C, 'requests', 'r1'), req('r1')));
    await assertFails(getDoc(doc(anon(), 'clinics', C, 'requests', 'r1')));
    await assertSucceeds(getDoc(doc(staff('staffMittal'), 'clinics', C, 'requests', 'r1')));
    await assertFails(updateDoc(doc(anon(), 'clinics', C, 'requests', 'r1'), { status: 'done' }));
    await assertFails(updateDoc(doc(staff('staffMittal'), 'clinics', C, 'requests', 'r1'), { name: 'X' }));
    await assertSucceeds(updateDoc(doc(staff('staffMittal'), 'clinics', C, 'requests', 'r1'), { status: 'done' }));
    await assertFails(deleteDoc(doc(staff('staffMittal'), 'clinics', C, 'requests', 'r1')));
  });
});

describe('Google sign-in', () => {
  const g = (uid: string, email: string, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified, firebase: { sign_in_provider: 'google.com' } }).firestore();
  const signup = async (db: ReturnType<typeof g>, uid: string) => { const b = writeBatch(db); b.set(doc(db, 'clinics', 'c-' + uid), { name: 'Dr G', ownerUid: uid, doctors: [{ id: 'd1' }] }); b.set(doc(db, 'staff', uid), { clinicId: 'c-' + uid }); await b.commit(); };
  it('a verified Google account can create its own clinic', async () => { await assertSucceeds(signup(g('gU1', 'a@x.in'), 'gU1')); });
  it('an unverified Google email cannot', async () => { await assertFails(signup(g('gU2', 'a@x.in', false), 'gU2')); });
  it('reads only its own licence', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'licenses', 'a@x.in'), { email: 'a@x.in', plan: 'monthly', until: 4102444800000 }); });
    await assertSucceeds(getDoc(doc(g('gU3', 'a@x.in'), 'licenses', 'a@x.in')));
    await assertFails(getDoc(doc(g('gU3', 'b@x.in'), 'licenses', 'a@x.in')));
    await assertFails(getDoc(doc(g('gU4', 'a@x.in', false), 'licenses', 'a@x.in')));
  });
  it('the owner email works as admin through Google too', async () => { await assertSucceeds(getDocs(collection(g('own', 'orthovault1@gmail.com'), 'licenses'))); });
});

describe('usage counts', () => {
  const pw = (uid: string, email: string) => env.authenticatedContext(uid, { email, email_verified: true, firebase: { sign_in_provider: 'password' } }).firestore();
  const row = (email: string, over: Record<string, unknown> = {}) => ({ email, created: 1760000000000, lastSeen: 1765000000000, rx: 4, final: 3, rx7: 2, rx30: 3, patients: 5, bills: 2, bills30: 2, ...over });
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'admins', 'adminU'), { ok: true });
      await setDoc(doc(db, 'usage', 'u2'), row('two@x.in'));
    });
  });
  it('a doctor writes and reads only their own counts', async () => {
    const d = pw('u1', 'one@x.in');
    await assertSucceeds(setDoc(doc(d, 'usage', 'u1'), row('one@x.in')));
    await assertSucceeds(setDoc(doc(d, 'usage', 'u1'), row('One@X.in'.toLowerCase(), { rx: 9, final: 7 })));
    await assertSucceeds(getDoc(doc(d, 'usage', 'u1')));
    await assertFails(getDoc(doc(d, 'usage', 'u2')));
    await assertFails(getDocs(collection(d, 'usage')));
    await assertFails(setDoc(doc(d, 'usage', 'u2'), row('one@x.in')));
    await assertFails(deleteDoc(doc(d, 'usage', 'u1')));
  });
  it('only the fixed numeric fields are accepted', async () => {
    const d = pw('u1', 'one@x.in');
    await assertFails(setDoc(doc(d, 'usage', 'u1'), { ...row('one@x.in'), patientName: 'Ramesh' }));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { rx: 'many' })));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { rx: -1 })));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('other@x.in')));
    const { bills30: _gone, ...partial } = row('one@x.in');
    await assertFails(setDoc(doc(d, 'usage', 'u1'), partial));
  });
  it('per-day counts and active days are accepted, but bounded', async () => {
    const d = pw('u1', 'one@x.in');
    await assertSucceeds(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { daily: { '2026-12-01': [2, 1] }, act: ['2026-12-01'] })));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { daily: 'text' })));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { act: Array.from({ length: 63 }, (_, i) => String(i)) })));
  });
  it('an invite code is accepted, but only a short string', async () => {
    const d = pw('u1', 'one@x.in');
    await assertSucceeds(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { ref: 'K3J9A2B' })));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { ref: 'x'.repeat(30) })));
    await assertFails(setDoc(doc(d, 'usage', 'u1'), row('one@x.in', { ref: 5 })));
  });
  it('anonymous and phone users cannot write', async () => {
    await assertFails(setDoc(doc(anon(), 'usage', 'u1'), row('one@x.in')));
    await assertFails(setDoc(doc(patient(A), 'usage', 'u1'), row('one@x.in')));
  });
  it('an admin reads everyone', async () => {
    await assertSucceeds(getDocs(collection(pw('adminU', 'admin@x.in'), 'usage')));
    await assertSucceeds(getDocs(collection(pw('ownerU', 'orthovault1@gmail.com'), 'usage')));
  });
});

describe('mera rx links', () => {
  const pw = (uid: string, email: string) => env.authenticatedContext(uid, { email, email_verified: true, firebase: { sign_in_provider: 'password' } }).firestore();
  const TOKEN = 'k7Qx2mP9aB3cD4eF5gH6iJ';
  const link = (by: string, over: Record<string, unknown> = {}) => ({ v: 1, by, clinic: 'Sample Clinic', doctor: 'Dr. A', patient: 'Ramesh', lang: 'en', date: '2026-12-31', dx: 'Knee OA', meds: [{ n: 'PCM 650', d: 'one tablet twice daily', s: ['morning', 'night'] }], advice: ['Ice'], fu: '2027-01-14', tests: '', book: '', createdAt: Date.now(), expiresAt: Date.now() + 90 * 86400000, ...over });
  it('a signed-in doctor creates a link; anyone with the link can open it; nobody can list', async () => {
    const d = pw('docA', 'a@x.in');
    await assertSucceeds(setDoc(doc(d, 'rxlinks', TOKEN), link('docA')));
    await assertSucceeds(getDoc(doc(anon(), 'rxlinks', TOKEN)));
    await assertFails(getDocs(collection(anon(), 'rxlinks')));
    await assertFails(getDocs(collection(d, 'rxlinks')));
  });
  it('rejects a short id, someone else as owner, extra fields and a far expiry', async () => {
    const d = pw('docA', 'a@x.in');
    await assertFails(setDoc(doc(d, 'rxlinks', 'short'), link('docA')));
    await assertFails(setDoc(doc(d, 'rxlinks', TOKEN), link('docB')));
    await assertFails(setDoc(doc(d, 'rxlinks', TOKEN), { ...link('docA'), phone: '9829012345' }));
    await assertFails(setDoc(doc(d, 'rxlinks', TOKEN), link('docA', { expiresAt: Date.now() + 400 * 86400000 })));
    await assertFails(setDoc(doc(anon(), 'rxlinks', TOKEN), link('docA')));
  });
  it('an expired link cannot be opened; only its owner deletes it; no edits', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'rxlinks', 'oldoldoldoldoldoldoldold'), link('docA', { expiresAt: Date.now() - 1000 })); await setDoc(doc(ctx.firestore(), 'rxlinks', TOKEN), link('docA')); });
    await assertFails(getDoc(doc(anon(), 'rxlinks', 'oldoldoldoldoldoldoldold')));
    await assertFails(updateDoc(doc(pw('docA', 'a@x.in'), 'rxlinks', TOKEN), { dx: 'changed' }));
    await assertFails(deleteDoc(doc(pw('docB', 'b@x.in'), 'rxlinks', TOKEN)));
    await assertSucceeds(deleteDoc(doc(pw('docA', 'a@x.in'), 'rxlinks', TOKEN)));
  });
});
