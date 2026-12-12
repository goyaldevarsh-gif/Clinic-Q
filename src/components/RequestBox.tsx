import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import type { Clinic } from '../lib/types';
import { sendRequest } from '../lib/firestoreStore';
import { useT } from '../lib/i18n';

/** Two simpler ways to ask for an appointment without logging in. Each one shows only if the clinic switched it on. */
export function RequestBox({ clinic }: { clinic: Clinic }) {
  const t = useT();
  const [open, setOpen] = useState(false); const [done, setDone] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [name, setName] = useState(''); const [age, setAge] = useState(''); const [phone, setPhone] = useState(''); const [when, setWhen] = useState(''); const [reason, setReason] = useState('');
  if (!clinic.openRequests && !clinic.whatsapp) return null;
  const wa = clinic.whatsapp ? `https://wa.me/91${clinic.whatsapp}?text=${encodeURIComponent(`Hello ${clinic.name}, I would like an appointment.`)}` : '';
  const send = async () => {
    if (!name.trim()) return setErr(t('Please enter your name'));
    if (!/^[6-9]\d{9}$/.test(phone)) return setErr(t('Enter a valid 10-digit mobile number'));
    setBusy(true); setErr('');
    try { await sendRequest(clinic.id, { name: name.trim().slice(0, 80), age: age.trim().slice(0, 3), phone, when: when.trim().slice(0, 60), reason: reason.trim().slice(0, 200) }); setDone(true); }
    catch { setErr(t('Could not send. Please try again.')); }
    setBusy(false);
  };
  return (
    <div className="card mt-4 p-5">
      <div className="mb-3 text-center text-sm font-bold text-ink-2">{t('No OTP? Ask the clinic directly')}</div>
      {wa && <a className="btn-primary flex w-full items-center justify-center gap-2" href={wa} target="_blank" rel="noreferrer"><MessageCircle size={18} />{t('Book on WhatsApp')}</a>}
      {clinic.openRequests && !done && (<>
        {!open && <button className={`${wa ? 'mt-3 ' : ''}w-full text-sm font-semibold text-primary-dark`} onClick={() => setOpen(true)}>{t('Request an appointment (no OTP)')}</button>}
        {open && (<div className="mt-3">
          <label className="lbl" htmlFor="rq-n">{t('Name')}</label><input id="rq-n" className="field" value={name} onChange={(e) => setName(e.target.value)} />
          <label className="lbl mt-3" htmlFor="rq-a">{t('Age')}</label><input id="rq-a" className="field" inputMode="numeric" maxLength={3} value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, ''))} />
          <label className="lbl mt-3" htmlFor="rq-p">{t('Mobile number')}</label><input id="rq-p" className="field" inputMode="numeric" maxLength={10} value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} />
          <label className="lbl mt-3" htmlFor="rq-w">{t('Preferred day')}</label><input id="rq-w" className="field" maxLength={60} placeholder={t('e.g. Monday morning')} value={when} onChange={(e) => setWhen(e.target.value)} />
          <label className="lbl mt-3" htmlFor="rq-r">{t('Problem (optional)')}</label><input id="rq-r" className="field" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn-primary mt-4 w-full" disabled={busy} onClick={send}>{t('Send request')}</button>
          {err && <div className="mt-3 rounded-lg bg-bad-50 px-3 py-2 text-sm font-medium text-bad" role="alert">{err}</div>}
        </div>)}
      </>)}
      {done && <div className="rounded-lg bg-ok-50 px-3 py-2 text-center text-sm font-semibold text-ok">{t('Request sent. The clinic will contact you to confirm.')}</div>}
    </div>
  );
}
