import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CalendarDays, Check, ClipboardList, Pill, ShieldAlert, Sun, Sunset, Moon, Sunrise } from 'lucide-react';

/** "Prescription link": one finished prescription as a page the patient opens from a WhatsApp link. No login; the long random id in the link is the key. */
type Slot = 'morning' | 'afternoon' | 'evening' | 'night';
interface RxMed { n: string; d: string; s?: Slot[] }
interface RxDoc { clinic: string; doctor: string; patient: string; lang: 'en' | 'hi' | 'both'; date: string; dx?: string; meds: RxMed[]; advice?: string[]; fu?: string; tests?: string; book?: string; expiresAt: number }

const SLOTS: { k: Slot; en: string; hi: string; Icon: typeof Sun }[] = [
  { k: 'morning', en: 'Morning', hi: 'सुबह', Icon: Sunrise }, { k: 'afternoon', en: 'Afternoon', hi: 'दोपहर', Icon: Sun },
  { k: 'evening', en: 'Evening', hi: 'शाम', Icon: Sunset }, { k: 'night', en: 'Night', hi: 'रात', Icon: Moon },
];
const T = {
  en: { title: 'My prescription', today: "Today's medicines", ticked: 'taken', other: 'Other medicines', advice: 'Advice', fu: 'Next visit', tests: 'Tests to do', book: 'Book your next visit', gone: 'This link has expired or is not valid. Please ask the clinic to send it again.', load: 'Opening your prescription…', note: 'Follow your doctor\'s advice. This page is only a copy of your prescription; it is not a replacement for a doctor visit.', dx: 'Diagnosis' },
  hi: { title: 'मेरा पर्चा', today: 'आज की दवाइयाँ', ticked: 'ली', other: 'अन्य दवाइयाँ', advice: 'सलाह', fu: 'अगली विज़िट', tests: 'जाँचें', book: 'अगली विज़िट बुक करें', gone: 'यह लिंक पुराना हो गया है या सही नहीं है। कृपया क्लिनिक से दोबारा भेजने को कहें।', load: 'आपका पर्चा खुल रहा है…', note: 'डॉक्टर की सलाह मानें। यह पन्ना सिर्फ आपके पर्चे की कॉपी है, डॉक्टर से मिलने का विकल्प नहीं।', dx: 'निदान' },
};
const fuText = (iso: string, hi: boolean) => { const d = new Date(iso + 'T00:00:00'); return isNaN(+d) ? iso : d.toLocaleDateString(hi ? 'hi-IN' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); };

export function RxLink() {
  const { token } = useParams();
  const [doc, setDoc] = useState<RxDoc | null | undefined>(undefined);
  const [lang, setLang] = useState<'en' | 'hi'>('en');
  const key = `rxl-${token}-${new Date().toISOString().slice(0, 10)}`;
  const [done, setDone] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; } });

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const { db, F } = await import('../lib/fbsdk');
        const s = await F.getDoc(F.doc(db, 'rxlinks', token || 'x'));
        if (off) return;
        const d = s.exists() ? (s.data() as RxDoc) : null;
        setDoc(d && d.expiresAt > Date.now() ? d : null);
        if (d) setLang(d.lang === 'hi' ? 'hi' : 'en');
      } catch { if (!off) setDoc(null); }
    })();
    return () => { off = true; };
  }, [token]);

  const t = T[lang]; const hi = lang === 'hi';
  const toggle = (id: string) => setDone((p) => { const n = { ...p, [id]: !p[id] }; try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* ignore */ } return n; });
  const rows = useMemo(() => {
    if (!doc) return { timed: [] as { slot: Slot; id: string; m: RxMed }[], other: [] as { id: string; m: RxMed }[] };
    const timed: { slot: Slot; id: string; m: RxMed }[] = []; const other: { id: string; m: RxMed }[] = [];
    doc.meds.forEach((m, i) => { if (m.s?.length) m.s.forEach((s) => timed.push({ slot: s, id: `${i}-${s}`, m })); else other.push({ id: `${i}`, m }); });
    return { timed, other };
  }, [doc]);

  if (doc === undefined) return <div className="p-10 text-center text-ink-2">{T.en.load}</div>;
  if (!doc) return <div className="mx-auto max-w-md p-8 text-center"><ShieldAlert className="mx-auto text-warn" size={40} /><p className="mt-3 text-sm font-semibold text-ink-2">{T.en.gone}<br />{T.hi.gone}</p></div>;
  const total = rows.timed.length; const n = rows.timed.filter((r) => done[r.id]).length;

  return (
    <div className="min-h-screen bg-surface pb-10">
      <div className="bg-gradient-to-br from-primary to-primary-dark px-5 pb-6 pt-5 text-white">
        <div className="mx-auto flex max-w-md items-start justify-between gap-3">
          <div><div className="text-xs font-semibold text-white/80">{doc.clinic}</div><h1 className="mt-1 text-2xl font-extrabold">{t.title}</h1>
            <div className="mt-1 text-sm text-white/90">{doc.patient} · {doc.doctor}</div></div>
          <button onClick={() => setLang(hi ? 'en' : 'hi')} className="rounded-full border border-white/40 px-3 py-1 text-xs font-bold">{hi ? 'EN' : 'हिं'}</button>
        </div>
      </div>
      <div className="mx-auto -mt-3 max-w-md space-y-3 px-4">
        {doc.dx && <div className="card p-4 text-sm"><span className="font-bold text-primary-dark">{t.dx}: </span>{doc.dx}</div>}

        {total > 0 && <section className="card p-4">
          <div className="flex items-center justify-between"><h2 className="flex items-center gap-2 font-extrabold"><Pill size={18} className="text-primary" />{t.today}</h2>
            <span className="rounded-full bg-primary-50 px-2.5 py-0.5 text-xs font-bold text-primary-dark">{n}/{total} {t.ticked}</span></div>
          {SLOTS.filter((s) => rows.timed.some((r) => r.slot === s.k)).map((s) => (
            <div key={s.k} className="mt-3"><div className="flex items-center gap-1.5 text-sm font-bold text-ink-2"><s.Icon size={16} />{hi ? s.hi : s.en}</div>
              <div className="mt-1.5 space-y-2">{rows.timed.filter((r) => r.slot === s.k).map((r) => (
                <button key={r.id} onClick={() => toggle(r.id)} aria-pressed={!!done[r.id]} className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left ${done[r.id] ? 'border-ok/40 bg-ok/10' : 'border-line bg-white'}`}>
                  <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${done[r.id] ? 'border-ok bg-ok text-white' : 'border-line'}`}>{done[r.id] && <Check size={14} />}</span>
                  <span><span className="block font-bold">{r.m.n}</span><span className="block text-xs text-ink-2">{r.m.d}</span></span>
                </button>))}</div></div>))}
        </section>}

        {rows.other.length > 0 && <section className="card p-4"><h2 className="flex items-center gap-2 font-extrabold"><Pill size={18} className="text-primary" />{total ? t.other : t.today}</h2>
          <ul className="mt-2 space-y-2">{rows.other.map((r) => <li key={r.id} className="rounded-xl border border-line bg-white p-3"><div className="font-bold">{r.m.n}</div><div className="text-xs text-ink-2">{r.m.d}</div></li>)}</ul></section>}

        {doc.advice && doc.advice.length > 0 && <section className="card p-4"><h2 className="flex items-center gap-2 font-extrabold"><ClipboardList size={18} className="text-primary" />{t.advice}</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{doc.advice.map((a, i) => <li key={i}>{a}</li>)}</ul></section>}

        {(doc.fu || doc.tests) && <section className="card space-y-2 p-4 text-sm">
          {doc.fu && <div className="flex items-start gap-2"><CalendarDays size={18} className="mt-0.5 text-primary" /><div><div className="font-extrabold">{t.fu}</div>{fuText(doc.fu, hi)}</div></div>}
          {doc.tests && <div><div className="font-extrabold">{t.tests}</div>{doc.tests}</div>}
        </section>}

        {doc.book && /^https:\/\//.test(doc.book) && <a href={doc.book} className="block rounded-xl bg-primary py-3 text-center font-extrabold text-white">{t.book}</a>}
        <p className="px-2 text-center text-[11px] text-ink-2">{t.note}</p>
      </div>
    </div>
  );
}
