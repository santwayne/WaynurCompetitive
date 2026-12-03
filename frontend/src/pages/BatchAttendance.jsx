import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { ErrorNote, Loading, useApi } from '../components/ui.jsx';
import { confirmDialog } from '../components/confirm.jsx';

// Attendance for one batch and day: take a photo of the paper register (Claude
// ticks who is absent), check the ticks, save, then send to parents. Teachers
// can also just send the photo to the centre's WhatsApp number.

const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const nice = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// Phone photos are 3–8 MB; shrink to 1800 px JPEG (~300–700 KB) before upload.
export function shrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1800 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.82).split(',')[1]);
    };
    img.onerror = () => reject(new Error('Could not open that file as a photo'));
    img.src = URL.createObjectURL(file);
  });
}

export default function BatchAttendance() {
  const { id } = useParams();
  // From the Batches page "Register photo" card: the photo was already read.
  const fromPhoto = useLocation().state?.photo || null;
  const pendingPhoto = useRef(fromPhoto);
  const [date, setDate] = useState(fromPhoto?.date || todayIST());
  const [section, setSection] = useState(fromPhoto?.section || '');
  const [data, error, reload] = useApi(() => Promise.all([api(`/centre/batches/${id}`), api(`/classes/batches/${id}/attendance?date=${date}${section ? `&section=${encodeURIComponent(section)}` : ''}`)]), [id, date, section]);
  const [absent, setAbsent] = useState(new Set());
  const [unsure, setUnsure] = useState(new Set());
  const [source, setSource] = useState('manual');
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (!data) return;
    const p = pendingPhoto.current;
    if (p) {
      pendingPhoto.current = null;
      setAbsent(new Set(p.absent)); setUnsure(new Set(p.unsure)); setSource('photo');
      setMsg(`Read from the photo: ${p.absent.length} absent${p.unsure.length ? `, ${p.unsure.length} not clear (highlighted, marked present)` : ''}. Check the ticks, then save.${p.note ? ` Note: ${p.note}` : ''}`);
      return;
    }
    setAbsent(new Set(data[1].absent)); setUnsure(new Set()); setSource(data[1].session?.source || 'manual');
  }, [data]);

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const [{ batch, teachers }, att] = data;
  const toggle = (sid) => { const n = new Set(absent); if (n.has(sid)) n.delete(sid); else n.add(sid); setAbsent(n); };

  async function readPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr(null); setMsg(null); setBusy('photo');
    try {
      const image = await shrink(file);
      const r = await api(`/classes/batches/${id}/attendance/read-photo`, { method: 'POST', body: { image, mediaType: 'image/jpeg', section: section || null, date } });
      setAbsent(new Set(r.absent)); setUnsure(new Set(r.unsure)); setSource('photo');
      setMsg(`Read from the photo: ${r.absent.length} absent${r.unsure.length ? `, ${r.unsure.length} not clear (highlighted, marked present)` : ''}. Check the ticks, then save.${r.note ? ` Note: ${r.note}` : ''}`);
    } catch (x) { setErr(x.message); } finally { setBusy(null); }
  }
  async function save(notify) {
    setErr(null); setMsg(null); setBusy(notify ? 'send' : 'save');
    try {
      const r = await api(`/classes/batches/${id}/attendance`, { method: 'PUT', body: { date, section: section || null, absentIds: [...absent], source, notify } });
      const s = r.sent;
      setMsg(`Saved: ${r.present} present, ${r.absent} absent.${s ? ` Messages to parents: ${s.sent} sent${s.no_number ? `, ${s.no_number} without a parent number` : ''}${s.already ? `, ${s.already} already sent` : ''}${s.skipped ? `, ${s.skipped} not sent (WhatsApp not connected)` : ''}${s.failed ? `, ${s.failed} failed` : ''}.` : ''}`);
      reload();
    } catch (x) { setErr(x.message); } finally { setBusy(null); }
  }
  const parents = att.students.filter((st) => absent.has(st.id) && st.has_parent).length;

  return (
    <div className="space-y-6">
      <div><Link to={`/batch/${id}`} className="text-sm text-ink-soft">← {batch.name}</Link><h1 className="h1">Attendance</h1>
        <p className="text-sm text-ink-soft">On WhatsApp: {teachers.length ? teachers.map((t) => t.name).join(', ') : 'any teacher'} can send a photo of the register to the centre's number, check the absent list, and reply OK to message parents.</p>
      </div>

      <section className="card flex flex-wrap items-end gap-3">
        <div><label className="label" htmlFor="ad">Date</label><input id="ad" type="date" className="input" max={todayIST()} value={date} onChange={(e) => setDate(e.target.value)} /></div>
        {(batch.sections || []).length > 0 && (
          <div><label className="label" htmlFor="as">Section</label>
            <select id="as" className="input" value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">Whole batch</option>{batch.sections.map((x) => <option key={x} value={x}>{x}</option>)}
            </select></div>
        )}
        <label className={`btn-ghost cursor-pointer ${busy ? 'pointer-events-none opacity-60' : ''}`}>
          {busy === 'photo' ? 'Reading the register…' : 'Read from register photo'}
          <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={readPhoto} />
        </label>
        {att.session && <span className="text-sm text-ink-soft">Saved for {nice(att.session.class_date)}{att.session.sent_at ? ' · parents messaged' : ' · parents not messaged yet'}</span>}
      </section>

      <ErrorNote error={err} />{msg && <p className="rounded-lg bg-secondary px-3 py-2 text-sm">{msg}</p>}

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">{nice(date)}: tick who is absent</h2>
          <span className="text-sm"><strong>{att.students.length - absent.size}</strong> present · <strong className="text-destructive">{absent.size}</strong> absent</span>
        </div>
        {att.students.length ? (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {att.students.map((st) => (
              <li key={st.id}>
                <label className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${absent.has(st.id) ? 'border-destructive bg-destructive/10' : unsure.has(st.id) ? 'border-amber-warm bg-amber-warm/10' : 'border-border'}`}>
                  <input type="checkbox" checked={absent.has(st.id)} onChange={() => toggle(st.id)} aria-label={`${st.name} absent`} />
                  <span className="flex-1">{st.roll_no ? <span className="mr-1 text-ink-soft">{st.roll_no}.</span> : null}{st.name}</span>
                  {absent.has(st.id) && <span className="text-xs font-semibold text-destructive">Absent</span>}
                  {!absent.has(st.id) && unsure.has(st.id) && <span className="text-xs">check</span>}
                  {!st.has_parent && <span className="text-xs text-ink-soft" title="No parent number">no parent no.</span>}
                </label>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-ink-soft">No students in this {section ? 'section' : 'batch'}.</p>}
        <div className="flex flex-wrap gap-2 pt-2">
          <button className="btn-ghost" disabled={!!busy || !att.students.length} onClick={() => save(false)}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
          <button className="btn-primary" disabled={!!busy || !absent.size}
            onClick={async () => (await confirmDialog(`Save and send the absent message to ${parents} parent${parents === 1 ? '' : 's'}?`)) && save(true)}>
            {busy === 'send' ? 'Sending…' : `Save and message ${parents} parent${parents === 1 ? '' : 's'}`}
          </button>
        </div>
      </section>

      {att.recent.length > 0 && (
        <section className="card overflow-x-auto">
          <h2 className="h2 mb-2">Recent registers</h2>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-ink-soft"><th className="py-2">Date</th><th>Section</th><th>Present</th><th>Absent</th><th>Taken</th><th>Parents</th></tr></thead>
            <tbody>{att.recent.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="py-2"><button className="font-medium text-terracotta" onClick={() => { setSection(r.section || ''); setDate(r.class_date); }}>{nice(r.class_date)}</button></td>
                <td>{r.section || 'Whole batch'}</td><td>{r.present}</td><td>{r.absent}</td><td>{r.source === 'photo' ? 'Photo' : 'By hand'}</td>
                <td>{r.sent_at ? 'Messaged' : r.approval === 'pending' ? 'Waiting for teacher OK' : r.approval === 'cancelled' ? 'Stopped' : r.absent ? 'Not messaged' : '–'}</td>
              </tr>))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
