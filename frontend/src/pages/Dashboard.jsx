import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, getSession, studentLoginLink, updateSession, fmtMarks } from '../api.js';
import { Bar, ErrorNote, Loading, useApi } from '../components/ui.jsx';
import { STATUS_LABEL, STATUS_STYLE } from './BatchSyllabus.jsx';
import { shrink } from './BatchAttendance.jsx';
import { confirmDialog } from '../components/confirm.jsx';

const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

// Attendance from a register photo, for any batch the person can see: pick the
// batch, take the photo, and the batch's attendance page opens with the absent
// students already ticked (nothing is saved until they check and save).
function RegisterPhoto({ batches }) {
  const nav = useNavigate();
  const [batchId, setBatchId] = useState(batches.length === 1 ? String(batches[0].id) : '');
  const [section, setSection] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const batch = batches.find((b) => String(b.id) === batchId);
  async function read(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !batch) return;
    setErr(null); setBusy(true);
    try {
      const date = todayIST();
      const image = await shrink(file);
      const r = await api(`/classes/batches/${batch.id}/attendance/read-photo`, { method: 'POST', body: { image, mediaType: 'image/jpeg', section: section || null, date } });
      nav(`/batch/${batch.id}/attendance`, { state: { photo: { ...r, date, section } } });
    } catch (x) { setErr(x.message); setBusy(false); }
  }
  if (!batches.length) return null;
  return (
    <section className="card space-y-3">
      <h2 className="h2">Attendance from a register photo</h2>
      <ErrorNote error={err} />
      <div className="flex flex-wrap items-end gap-2">
        <div><label className="label" htmlFor="rpb">Batch</label>
          <select id="rpb" className="input" value={batchId} onChange={(e) => { setBatchId(e.target.value); setSection(''); }}>
            <option value="">Pick a batch…</option>{batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select></div>
        {(batch?.sections || []).length > 0 && (
          <div><label className="label" htmlFor="rps">Section</label>
            <select id="rps" className="input" value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">Whole batch</option>{batch.sections.map((x) => <option key={x} value={x}>{x}</option>)}
            </select></div>
        )}
        <label className={`btn-primary cursor-pointer ${!batch || busy ? 'pointer-events-none opacity-50' : ''}`}>
          {busy ? 'Reading the register…' : 'Take / upload register photo'}
          <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={!batch || busy} onChange={read} />
        </label>
      </div>
      <p className="text-xs text-ink-soft">Today's register. The absent students are ticked for you to check on the next page; parents are messaged only after you save and send.</p>
    </section>
  );
}

export default function Dashboard() {
  const s = getSession();
  const lead = ['owner', 'academic_head'].includes(s.role);
  const [data, error, reload] = useApi(() => Promise.all([api('/centre/batches'), api('/syllabus/exam-patterns'), api('/centre/whatsapp'), api('/auth/me'), api('/classes/approvals'), api('/classes/plans/mine')]));
  const [f, setF] = useState({ name: '', examPatternId: '' });
  const [err, setErr] = useState(null);
  const [planErr, setPlanErr] = useState(null);

  async function add(e) {
    e.preventDefault(); setErr(null);
    // Without a pattern a batch's tests are +1 with no negative marking.
    if (f.examPatternId === 'none' && !(await confirmDialog('No exam pattern: tests in this batch will give +1 per correct answer and no negative marking. Continue?'))) return;
    try {
      await api('/centre/batches', { method: 'POST', body: { name: f.name, examPatternId: f.examPatternId && f.examPatternId !== 'none' ? Number(f.examPatternId) : null } });
      setF({ name: '', examPatternId: '' }); reload();
    } catch (x) { setErr(x.message); }
  }
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const [{ batches }, { patterns }, wa, me, { approvals }, mine] = data;
  const { plans, coverage, today } = mine;
  async function setStatus(p, status) {
    setPlanErr(null);
    try { await api(`/classes/plans/${p.id}`, { method: 'PATCH', body: { status } }); reload(); } catch (x) { setPlanErr(x.message); }
  }
  // Classes still to do first, then the last week's (so a finished class can be marked Completed).
  const schedule = [...plans.filter((p) => p.class_date >= today || ['planned', 'in_progress'].includes(p.status))]
    .filter((p) => p.status !== 'cancelled');
  const myBatchIds = [...new Set(plans.map((p) => p.batch_id))];
  const nice = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const code = me.centre?.code;
  if (code && code !== s.centreCode) updateSession({ centreCode: code });
  const studentLink = studentLoginLink(code);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">Batches</h1>
          <p className="text-sm text-ink-soft">Teach → Check → Diagnose → Intervene → Verify. Open a batch to run a test.</p>
        </div>
        <div className="text-sm text-ink-soft">Student login link: <code className="rounded bg-secondary px-2 py-1">{studentLink}</code> · App centre code: <code className="rounded bg-secondary px-2 py-1 font-semibold tracking-widest">{code}</code></div>
      </div>
      <RegisterPhoto batches={batches.filter((b) => b.active && b.students > 0)} />
      {approvals.length > 0 && (
        <section className="card border-terracotta">
          <h2 className="h2 mb-2">Waiting for your OK ({approvals.length})</h2>
          <ul className="divide-y divide-border text-sm">
            {approvals.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{x.kind === 'absent' ? `Absent list, ${x.batch}, ${nice(x.class_date)}` : `${x.label} progress report, ${x.batch}`}</span>
                <Link className="font-semibold text-terracotta" to={x.kind === 'absent' ? `/batch/${x.batch_id}/attendance` : `/batch/${x.batch_id}/progress?month=${x.month}`}>Review</Link>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-soft">Or reply OK with the number on WhatsApp.</p>
        </section>
      )}
      {plans.length > 0 && (
        <section className="card space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="h2">My classes</h2>
            <span className="text-xs text-ink-soft">Set each class to In progress or Completed. Completed classes count towards syllabus coverage.</span>
          </div>
          <ErrorNote error={planErr} />
          {myBatchIds.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {myBatchIds.map((bid) => {
                const c = coverage[bid];
                const name = plans.find((p) => p.batch_id === bid)?.batch;
                return c && c.total > 0 ? (
                  <Link key={bid} to={`/batch/${bid}/syllabus`} className="space-y-1 rounded-lg border border-border p-3 text-sm hover:border-terracotta">
                    <div className="flex justify-between"><span className="font-medium">{name}</span><span>Syllabus {c.done} of {c.total}</span></div>
                    <Bar value={c.pct} />
                  </Link>
                ) : null;
              })}
            </div>
          )}
          {schedule.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-ink-soft"><th className="py-2 pr-3">Date</th><th className="pr-3">Batch</th><th className="pr-3">Subject</th><th className="pr-3">Topic</th><th className="pr-3">What is taught</th><th className="pr-3">Status</th></tr></thead>
                <tbody>
                  {schedule.slice(0, 40).map((p) => (
                    <tr key={p.id} className={`border-t border-border ${p.class_date === today ? 'bg-secondary/50' : ''}`}>
                      <td className="whitespace-nowrap py-2 pr-3">{nice(p.class_date)}{p.class_date === today && <>{' '}<span className="ml-1.5 rounded border border-terracotta px-1.5 py-0.5 text-xs font-semibold text-terracotta">Today</span></>}</td>
                      <td className="py-2 pr-3"><Link to={`/batch/${p.batch_id}/syllabus`} className="font-medium">{p.batch}</Link>{p.section ? ` (${p.section})` : ''}</td>
                      <td className="py-2 pr-3">{p.subject || '–'}</td>
                      <td className="py-2 pr-3">{p.topic || '–'}</td>
                      <td className="py-2 pr-3">{p.title}{p.notes && <div className="text-xs text-ink-soft">{p.notes}</div>}</td>
                      <td className="py-1 pr-3">
                        <select className={`input !w-36 ${STATUS_STYLE[p.status]}`} aria-label={`Status of ${p.title}`} value={p.status} onChange={(e) => setStatus(p, e.target.value)}>
                          {['planned', 'in_progress', 'done'].map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-sm text-ink-soft">All your recent classes are completed.</p>}
        </section>
      )}
      {!wa.connected && (
        <p className="rounded-lg bg-secondary px-3 py-2 text-sm">WhatsApp is not connected yet, so students, parents and teachers get nothing on WhatsApp. The Waynur team connects your centre's number. <Link to="/whatsapp" className="font-semibold text-terracotta">What it does</Link></p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {batches.map((b) => (
          <Link key={b.id} to={`/batch/${b.id}`} className="card block hover:border-terracotta">
            <div className="h2">{b.name}</div>
            <div className={`mt-1 text-sm ${b.exam_pattern ? 'text-ink-soft' : 'font-semibold text-destructive'}`}>{b.exam_pattern || 'No exam pattern: no negative marking'}</div>
            <div className="mt-3 text-sm text-ink-soft">{b.students} students · {b.tests} tests</div>
          </Link>
        ))}
        {!batches.length && <p className="text-sm text-ink-soft">{lead ? 'No batches yet. Add your first one below.' : 'You are not a teacher of any batch yet. Ask the owner to tick you under Batch teachers on the batch page.'}</p>}
      </div>
      {lead && (
        <form onSubmit={add} className="card grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div><label className="label" htmlFor="bn">New batch name</label><input id="bn" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. CGL Morning 2026" required /></div>
          <div><label className="label" htmlFor="bp">Exam pattern</label>
            <select id="bp" className="input" value={f.examPatternId} onChange={(e) => setF({ ...f, examPatternId: e.target.value })} required>
              <option value="" disabled>Choose the exam pattern…</option>
              {patterns.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.version}) · +{fmtMarks(p.marks_correct)} / −{fmtMarks(p.marks_wrong)}</option>)}
              <option value="none">No exam pattern (+1, no negative marking)</option>
            </select>
          </div>
          <button className="btn-primary">Add batch</button>
          <div className="sm:col-span-3"><ErrorNote error={err} /></div>
        </form>
      )}
    </div>
  );
}
