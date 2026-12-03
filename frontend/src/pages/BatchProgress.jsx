import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { Bar, ErrorNote, Loading, useApi } from '../components/ui.jsx';
import { confirmDialog } from '../components/confirm.jsx';

// The monthly progress report. Nobody makes it by hand: on the 1st of every
// month it is made automatically (with a short note per student written by
// Claude) and sent to the batch teacher on WhatsApp. Parents get it only after
// the teacher replies OK, or presses "Approve and send" here.

const thisMonth = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
const pctText = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)}%`);

export default function BatchProgress() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || thisMonth();
  const [data, error, reload] = useApi(() => Promise.all([api(`/centre/batches/${id}`), api(`/classes/batches/${id}/progress?month=${month}`)]), [id, month]);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const [{ batch, teachers }, p] = data;
  const a = p.approval;
  const reports = new Map((a?.payload?.reports || []).map((r) => [r.student_id, r]));

  async function decide(kind) {
    setErr(null); setMsg(null); setBusy(kind);
    try {
      const r = await api(`/classes/approvals/${a.id}/${kind}`, { method: 'POST' });
      setMsg(kind === 'approve' ? `Sent to ${r.sent.sent} parents${r.sent.no_number ? ` (${r.sent.no_number} without a parent number)` : ''}.` : 'Stopped. Nothing was sent to parents.');
      reload();
    } catch (x) { setErr(x.message); } finally { setBusy(null); }
  }
  const approvers = teachers.length ? teachers.map((t) => t.name).join(', ') : 'the owner (no batch teacher set)';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><Link to={`/batch/${id}`} className="text-sm text-ink-soft">← {batch.name}</Link><h1 className="h1">Progress report · {p.label}</h1></div>
        <div><label className="label" htmlFor="pm">Month</label><input id="pm" type="month" className="input" max={thisMonth()} value={month} onChange={(e) => e.target.value && setParams({ month: e.target.value })} /></div>
      </div>
      <ErrorNote error={err} />{msg && <p className="rounded-lg bg-secondary px-3 py-2 text-sm">{msg}</p>}

      <section className="card space-y-2 text-sm">
        {!a && <p>The {p.label} report is made automatically on the 1st of the next month and sent on WhatsApp to {approvers} for OK. Parents get it only after that. Below are the numbers so far.</p>}
        {a?.status === 'pending' && (
          <>
            <p><strong>Waiting for OK.</strong> Sent to {approvers} on WhatsApp. Read the notes below; parents get exactly this.</p>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={!!busy} onClick={async () => (await confirmDialog(`Send the report to ${p.averages.parents} parents?`)) && decide('approve')}>{busy === 'approve' ? 'Sending…' : `Approve and send to ${p.averages.parents} parents`}</button>
              <button className="btn-ghost" disabled={!!busy} onClick={async () => (await confirmDialog('Stop this report? Parents will not get it.')) && decide('cancel')}>Stop</button>
            </div>
          </>
        )}
        {a?.status === 'approved' && <p className="text-green-800"><strong>Sent to parents</strong>{a.decided_by ? `, approved by ${a.decided_by}` : ''} on {new Date(a.decided_at).toLocaleString('en-IN')}.</p>}
        {a?.status === 'cancelled' && <p><strong>Stopped</strong>{a.decided_by ? ` by ${a.decided_by}` : ''}. Parents did not get it.</p>}
      </section>

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="card"><div className="text-sm text-ink-soft">Average attendance</div><div className="mt-1 font-display text-2xl font-semibold">{pctText(p.averages.attendance_pct)}</div></div>
        <div className="card"><div className="text-sm text-ink-soft">Average test score</div><div className="mt-1 font-display text-2xl font-semibold">{pctText(p.averages.test_pct)}</div></div>
        <div className="card"><div className="text-sm text-ink-soft">Syllabus covered</div><div className="mt-1 font-display text-2xl font-semibold">{p.syllabus.total ? `${p.syllabus.done} / ${p.syllabus.total}` : '–'}</div>{p.syllabus.total > 0 && <div className="mt-2"><Bar value={p.syllabus.pct} /></div>}</div>
      </section>

      <section className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-ink-soft"><th className="py-2">Student</th><th>Attendance</th><th>Tests</th><th>Average</th><th>Topics to work on</th>{a && <th>Note to parents</th>}</tr></thead>
          <tbody>{p.students.map((s) => (
            <tr key={s.id} className="border-t border-border align-top">
              <td className="py-2 font-medium">{s.roll_no ? <span className="mr-1 text-ink-soft">{s.roll_no}.</span> : null}{s.name}{!s.has_parent && <div className="text-xs font-normal text-ink-soft">no parent number</div>}</td>
              <td className={s.attendance.pct !== null && s.attendance.pct < 75 ? 'font-semibold text-destructive' : ''}>{s.attendance.total ? `${s.attendance.present}/${s.attendance.total} (${pctText(s.attendance.pct)})` : '–'}</td>
              <td>{s.tests || '–'}</td>
              <td className={s.test_avg_pct !== null && s.test_avg_pct < 50 ? 'font-semibold text-destructive' : ''}>{pctText(s.test_avg_pct)}</td>
              <td>{s.weak.length ? s.weak.join(', ') : '–'}</td>
              {a && <td className="max-w-xs text-ink-soft">{reports.get(s.id)?.remark || '–'}</td>}
            </tr>))}
          </tbody>
        </table>
        {!p.students.length && <p className="text-sm text-ink-soft">No students in this batch.</p>}
      </section>
    </div>
  );
}
