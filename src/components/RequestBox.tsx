import { useEffect, useMemo, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import type { Clinic } from '../lib/types';
import { dayCounts, sendRequest } from '../lib/firestoreStore';
import { addDays, fmt12, HORIZON_DAYS, nowHM, parseYmd, slotTimes, toMin, ymd } from '../lib/slots';
import { useT } from '../lib/i18n';

const dayText = (d: string) => parseYmd(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** Ways to ask for an appointment without logging in. Each one shows only if the clinic switched it on.
    The patient picks a real slot from the clinic's timings; it is held as a request until the clinic confirms it on WhatsApp. */
export function RequestBox({ clinic }: { clinic: Clinic }) {
  const t = useT();
  const [open, setOpen] = useState(false); const [done, setDone] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [name, setName] = useState(''); const [age, setAge] = useState(''); const [phone, setPhone] = useState(''); const [when, setWhen] = useState(''); const [reason, setReason] = useState('');
  const [docId, setDocId] = useState(clinic.doctors[0]?.id || ''); const [date, setDate] = useState(''); const [time, setTime] = useState('');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const doc = clinic.doctors.find((d) => d.id === docId);
  const now = new Date(); const today = ymd(now);
  const days = useMemo(() => {
    if (!doc) return [] as string[];
    const out: string[] = [];
    for (let n = 0; n < HORIZON_DAYS; n++) {
      const d = addDays(today, n);
      const ts = slotTimes(doc.schedule, d).filter((x) => d > today || toMin(x) > toMin(nowHM(new Date())));
      if (ts.length) out.push(d);
    }
    return out;
  }, [doc, today]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDate(days[0] || ''); setTime(''); }, [docId, days]);
  useEffect(() => { setTime(''); setCounts({}); if (doc && date) dayCounts(clinic.id, doc.id, date).then(setCounts); }, [clinic.id, doc, date]);
  const times = doc && date ? slotTimes(doc.schedule, date).filter((x) => date > today || toMin(x) > toMin(nowHM(new Date()))) : [];
  const full = (x: string) => doc ? (counts[x] ?? 0) >= doc.schedule.perSlot : false;
  const hasSlots = days.length > 0;
  if (clinic.openRequests === false && !clinic.whatsapp) return null;
  const wa = clinic.whatsapp ? `https://wa.me/91${clinic.whatsapp}?text=${encodeURIComponent(`Hello ${clinic.name}, I would like an appointment.`)}` : '';
  const send = async () => {
    if (!name.trim()) return setErr(t('Please enter your name'));
    if (!/^[6-9]\d{9}$/.test(phone)) return setErr(t('Enter a valid 10-digit mobile number'));
    if (hasSlots && !time) return setErr(t('Please pick a time slot'));
    setBusy(true); setErr('');
    const label = hasSlots ? `${dayText(date)}, ${fmt12(time)}` : when.trim().slice(0, 60);
    try {
      await sendRequest(clinic.id, { name: name.trim().slice(0, 80), age: age.trim().slice(0, 3), phone, when: label.slice(0, 60), reason: reason.trim().slice(0, 200), ...(hasSlots && doc ? { doctorId: doc.id, date, time } : {}) });
      setDone(label);
    } catch { setErr(t('Could not send. Please try again.')); }
    setBusy(false);
  };
  const chip = (on: boolean, dis = false) => `rounded-lg border px-3 py-2 text-sm font-bold ${on ? 'border-primary bg-primary text-white' : dis ? 'border-line bg-slate-100 text-slate-400 line-through' : 'border-line bg-white text-ink'}`;
  return (
    <div className="card mt-4 p-5">
      <div className="mb-3 text-center text-sm font-bold text-ink-2">{t('No OTP? Ask the clinic directly')}</div>
      {wa && <a className="btn-primary flex w-full items-center justify-center gap-2" href={wa} target="_blank" rel="noreferrer"><MessageCircle size={18} />{t('Book on WhatsApp')}</a>}
      {clinic.openRequests !== false && !done && (<>
        {!open && <button className={`${wa ? 'mt-3 ' : ''}w-full text-sm font-semibold text-primary-dark`} onClick={() => setOpen(true)}>{t('Request an appointment (no OTP)')}</button>}
        {open && (<div className="mt-3">
          <label className="lbl" htmlFor="rq-n">{t('Name')}</label><input id="rq-n" className="field" value={name} onChange={(e) => setName(e.target.value)} />
          <label className="lbl mt-3" htmlFor="rq-a">{t('Age')}</label><input id="rq-a" className="field" inputMode="numeric" maxLength={3} value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, ''))} />
          <label className="lbl mt-3" htmlFor="rq-p">{t('Mobile number')}</label><input id="rq-p" className="field" inputMode="numeric" maxLength={10} value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} />
          {hasSlots ? (<>
            {clinic.doctors.length > 1 && <><label className="lbl mt-3" htmlFor="rq-d">{t('Doctor')}</label><select id="rq-d" className="field" value={docId} onChange={(e) => setDocId(e.target.value)}>{clinic.doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></>}
            <div className="lbl mt-3">{t('Day')}</div>
            <div className="flex flex-wrap gap-2">{days.map((d) => <button type="button" key={d} className={chip(date === d)} onClick={() => setDate(d)}>{dayText(d)}</button>)}</div>
            <div className="lbl mt-3">{t('Time')}</div>
            <div className="flex flex-wrap gap-2">{times.map((x) => <button type="button" key={x} disabled={full(x)} className={chip(time === x, full(x))} onClick={() => setTime(x)}>{fmt12(x)}</button>)}</div>
          </>) : (<>
            <label className="lbl mt-3" htmlFor="rq-w">{t('Preferred day')}</label><input id="rq-w" className="field" maxLength={60} placeholder={t('e.g. Monday morning')} value={when} onChange={(e) => setWhen(e.target.value)} />
          </>)}
          <label className="lbl mt-3" htmlFor="rq-r">{t('Problem (optional)')}</label><input id="rq-r" className="field" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn-primary mt-4 w-full" disabled={busy} onClick={send}>{t('Send request')}</button>
          {err && <div className="mt-3 rounded-lg bg-bad-50 px-3 py-2 text-sm font-medium text-bad" role="alert">{err}</div>}
        </div>)}
      </>)}
      {done && <div className="rounded-lg bg-ok-50 px-3 py-2 text-center text-sm font-semibold text-ok">{hasSlots ? `${t('Slot requested')}: ${done}. ` : ''}{t('Request sent. The clinic will contact you to confirm.')}</div>}
    </div>
  );
}
