import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, getSession } from '../api.js';
import { Bar, ErrorNote, Loading, useApi } from '../components/ui.jsx';
import { shrink } from './BatchAttendance.jsx';
import { confirmDialog } from '../components/confirm.jsx';

// The batch's syllabus (owner / academic head upload it) and the date-wise
// class plan (teachers plan from the syllabus and mark classes done).

const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
export const STATUS_LABEL = { planned: 'Planned', in_progress: 'In progress', done: 'Completed', cancelled: 'Cancelled' };
export const STATUS_STYLE = { planned: 'text-ink-soft', in_progress: 'text-amber-700', done: 'text-green-700', cancelled: 'text-ink-soft line-through' };
const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const nice = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

const fileBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(new Error('Could not open that file'));
  r.readAsDataURL(file);
});

function SyllabusEditor({ batchId, current, allTopics, onSaved, onClose }) {
  const [order, setOrder] = useState(current.map((t) => t.topic_id));
  const [descs, setDescs] = useState(() => Object.fromEntries(allTopics.map((t) => [t.id, t.notes || ''])));
  const [add, setAdd] = useState('');
  const [pick, setPick] = useState('');
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(null);
  const byId = new Map(allTopics.map((t) => [t.id, t]));
  const move = (i, d) => { const o = [...order]; [o[i], o[i + d]] = [o[i + d], o[i]]; setOrder(o); };
  const appendLines = (text) => setAdd((cur) => (cur.trim() ? `${cur.trim()}\n${text}` : text));
  async function save() {
    setErr(null); setBusy('save');
    // Only descriptions that were changed are sent.
    const descriptions = Object.fromEntries(order.filter((id) => (descs[id] || '') !== (byId.get(id)?.notes || '')).map((id) => [id, descs[id] || '']));
    try { const r = await api(`/classes/batches/${batchId}/syllabus`, { method: 'PUT', body: { topicIds: order, add, descriptions } }); onSaved(r); }
    catch (x) { setErr(x.message); } finally { setBusy(null); }
  }
  async function loadSample() {
    setErr(null);
    try { appendLines((await api('/classes/sample-syllabus')).text); } catch (x) { setErr(x.message); }
  }
  async function upload(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr(null); setMsg(null); setBusy('file');
    try {
      const name = file.name.toLowerCase();
      let body;
      if (/\.(txt|csv|tsv|md)$/.test(name) || file.type.startsWith('text/')) body = { fileName: file.name, text: await file.text() };
      else if (file.type === 'application/pdf' || name.endsWith('.pdf')) {
        if (file.size > 5 * 1024 * 1024) throw new Error('The PDF is too large (max 5 MB). Upload only the syllabus pages.');
        body = { fileName: file.name, mediaType: 'application/pdf', data: await fileBase64(file) };
      } else if (file.type.startsWith('image/')) body = { fileName: file.name, mediaType: 'image/jpeg', data: await shrink(file) };
      else throw new Error('Upload a PDF, a photo, a .txt or a .csv file. For a Word file, save it as PDF first.');
      const r = await api('/classes/syllabus/read-file', { method: 'POST', body });
      appendLines(r.text);
      setMsg(`${r.topics.length} topics read from "${file.name}"${r.ai ? ' by AI' : ''}. Check them in the box below (fix anything), then press Save syllabus.${r.note ? ` Note: ${r.note}` : ''}`);
    } catch (x) { setErr(x.message); } finally { setBusy(null); }
  }
  const free = allTopics.filter((t) => !order.includes(t.id));
  return (
    <div className="space-y-4">
      <ErrorNote error={err} />
      {msg && <p className="rounded-lg bg-secondary px-3 py-2 text-sm">{msg}</p>}
      <ol className="divide-y divide-border rounded-lg border border-border text-sm">
        {order.map((id, i) => (
          <li key={id} className="space-y-1 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span><span className="mr-2 text-ink-soft">{i + 1}.</span>{byId.get(id)?.subject} · <strong>{byId.get(id)?.name}</strong></span>
              <span className="flex gap-2 text-ink-soft">
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
                <button type="button" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
                <button type="button" className="text-destructive" onClick={() => setOrder(order.filter((x) => x !== id))} aria-label="Remove">×</button>
              </span>
            </div>
            <input className="input !py-1 text-xs" maxLength={2000} aria-label={`What ${byId.get(id)?.name} covers`} placeholder="What this topic covers (sub-topics, content)…"
              value={descs[id] || ''} onChange={(e) => setDescs({ ...descs, [id]: e.target.value })} />
          </li>
        ))}
        {!order.length && <li className="px-3 py-2 text-ink-soft">Empty. Upload a syllabus file or add topics below.</li>}
      </ol>
      {free.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <select className="input !w-auto" aria-label="Add an existing topic" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Add an existing topic…</option>
            {free.map((t) => <option key={t.id} value={t.id}>{t.subject} · {t.name}</option>)}
          </select>
          <button type="button" className="btn-ghost" disabled={!pick} onClick={() => { setOrder([...order, Number(pick)]); setPick(''); }}>Add</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border p-3">
        <label className={`btn-primary cursor-pointer ${busy ? 'pointer-events-none opacity-50' : ''}`}>
          {busy === 'file' ? 'Reading the file…' : 'Upload syllabus file'}
          <input type="file" accept=".pdf,.txt,.csv,.tsv,application/pdf,text/plain,text/csv,image/*" className="sr-only" disabled={!!busy} onChange={upload} />
        </label>
        <span className="text-xs text-ink-soft">PDF, photo of the printed syllabus, .txt or .csv (Subject, Topic, Description). Topics and what each covers are read into the box below for you to check.</span>
      </div>
      <div>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <label className="label" htmlFor="newtopics">New topics, one per line as "Subject: Topic — what it covers" (added at the end, in this order)</label>
          <button type="button" className="mb-1 text-sm font-semibold text-terracotta" onClick={loadSample}>Load sample syllabus (SSC CGL / CHSL)</button>
        </div>
        <textarea id="newtopics" className="input h-40" value={add} onChange={(e) => setAdd(e.target.value)} placeholder={'Quantitative Aptitude: Percentages — basics, successive change, population\nQuantitative Aptitude: Profit & Loss — CP, SP, discount, marked price\nReasoning: Syllogism'} />
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save syllabus'}</button>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

// Fixed-date national holidays in the next 6 months, prefilled in "Holidays" (the owner edits the list;
// festivals like Diwali and Holi change date every year, so they are added by hand).
const FIXED_HOLIDAYS = [['01-26', 'Republic Day'], ['08-15', 'Independence Day'], ['10-02', 'Gandhi Jayanti'], ['12-25', 'Christmas']];
function upcomingHolidays(from) {
  const y = Number(from.slice(0, 4));
  const end = new Date(`${from}T00:00:00Z`); end.setUTCMonth(end.getUTCMonth() + 6);
  const last = end.toISOString().slice(0, 10);
  return [y, y + 1].flatMap((yy) => FIXED_HOLIDAYS.map(([md]) => `${yy}-${md}`)).filter((d) => d >= from && d <= last).sort();
}

// AI class plan: the syllabus → a date-wise schedule the owner / teacher can
// change row by row before saving. Nothing is saved until "Save class plan".
function PlanGenerator({ batch, syllabus, staff, defaultTeacher, onSaved, onClose }) {
  const [opt, setOpt] = useState({ startDate: todayIST(), weekdays: [1, 2, 3, 4, 5, 6], perDay: 1, section: '', teacherId: String(defaultTeacher ?? ''), includePlanned: false, holidays: upcomingHolidays(todayIST()).join(', ') });
  const [rows, setRows] = useState(null);
  const [ai, setAi] = useState(false);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const byTopic = new Map(syllabus.map((t) => [t.topic_id, t]));
  const setO = (k) => (e) => setOpt({ ...opt, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const toggleDay = (d) => setOpt({ ...opt, weekdays: opt.weekdays.includes(d) ? opt.weekdays.filter((x) => x !== d) : [...opt.weekdays, d] });
  const setRow = (i, patch) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  async function generate() {
    setErr(null); setBusy(true);
    try {
      const r = await api(`/classes/batches/${batch.id}/plans/generate`, { method: 'POST', body: { ...opt, holidays: undefined, skipDates: opt.holidays.split(/[\s,;]+/).filter(Boolean), perDay: Number(opt.perDay), teacherId: opt.teacherId ? Number(opt.teacherId) : null, section: opt.section || null } });
      setAi(r.ai);
      setRows(r.classes.map((c, i) => ({ key: i, classDate: c.class_date, topicId: c.topic_id ? String(c.topic_id) : '', title: c.title, status: c.status })));
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  }
  async function save() {
    setErr(null);
    const bad = rows.findIndex((r) => !r.classDate || (!r.topicId && !r.title.trim()));
    if (bad >= 0) { setErr(`Row ${bad + 1}: give it a date and a topic or what is taught.`); return; }
    setBusy(true);
    try {
      const r = await api(`/classes/batches/${batch.id}/plans/bulk`, { method: 'POST', body: { plans: rows.map((x) => ({
        classDate: x.classDate, topicId: x.topicId ? Number(x.topicId) : null, title: x.title, status: x.status,
        section: opt.section || null, teacherId: opt.teacherId ? Number(opt.teacherId) : undefined,
      })) } });
      onSaved(r);
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4 rounded-lg border border-terracotta p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Class plan from the syllabus</h3>
        <button type="button" className="text-sm text-ink-soft" onClick={onClose}>Close</button>
      </div>
      <ErrorNote error={err} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div><label className="label" htmlFor="gs">First class on</label><input id="gs" type="date" className="input" value={opt.startDate} onChange={setO('startDate')} /></div>
        <div><label className="label" htmlFor="gp">Classes a day</label><input id="gp" type="number" min="1" max="6" className="input" value={opt.perDay} onChange={setO('perDay')} /></div>
        <div><label className="label" htmlFor="gt">Teacher</label>
          <select id="gt" className="input" value={opt.teacherId} onChange={setO('teacherId')}>
            <option value="">Not set</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></div>
        {(batch.sections || []).length > 0 ? (
          <div><label className="label" htmlFor="gsec">For</label>
            <select id="gsec" className="input" value={opt.section} onChange={setO('section')}>
              <option value="">Whole batch</option>{batch.sections.map((x) => <option key={x} value={x}>Section {x}</option>)}
            </select></div>
        ) : <div />}
        <div className="sm:col-span-2 lg:col-span-4">
          <span className="label">Teaching days</span>
          <div className="flex flex-wrap gap-3 text-sm">
            {WEEKDAYS.map(([d, name]) => <label key={d} className="flex items-center gap-1"><input type="checkbox" checked={opt.weekdays.includes(d)} onChange={() => toggleDay(d)} />{name}</label>)}
            <label className="ml-4 flex items-center gap-1 text-ink-soft"><input type="checkbox" checked={opt.includePlanned} onChange={setO('includePlanned')} />Include topics already planned</label>
          </div>
        </div>
        <div className="sm:col-span-2 lg:col-span-4">
          <label className="label" htmlFor="gh">Holidays (no class), as YYYY-MM-DD separated by commas</label>
          <input id="gh" className="input" value={opt.holidays} onChange={setO('holidays')} placeholder="2026-12-25, 2027-01-26" />
          <p className="mt-1 text-xs text-ink-soft">National holidays are filled in. Add festival days (Diwali, Holi, Gurpurab…) and centre leave. Days that already have classes count towards "Classes a day".</p>
        </div>
      </div>
      <button type="button" className="btn-primary" disabled={busy} onClick={generate}>{busy && !rows ? 'Making the plan…' : rows ? 'Make it again' : 'Make class plan with AI'}</button>

      {rows && (
        <div className="space-y-3">
          <p className="text-sm text-ink-soft">{rows.length} classes{ai ? ', planned by AI' : ' (one per topic; AI was not available)'}. Change anything below, then save.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-ink-soft"><th className="py-2 pr-2">#</th><th className="pr-2">Date</th><th className="pr-2">Subject</th><th className="pr-2">Topic</th><th className="pr-2">What is taught</th><th className="pr-2">Status</th><th /></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.key} className="border-t border-border align-top">
                    <td className="py-2 pr-2 text-ink-soft">{i + 1}</td>
                    <td className="py-1 pr-2"><input type="date" className="input !w-36" aria-label={`Date of class ${i + 1}`} value={r.classDate} onChange={(e) => setRow(i, { classDate: e.target.value })} /></td>
                    <td className="py-2 pr-2 whitespace-nowrap">{byTopic.get(Number(r.topicId))?.subject || '–'}</td>
                    <td className="py-1 pr-2"><select className="input !w-48" aria-label={`Topic of class ${i + 1}`} value={r.topicId} onChange={(e) => setRow(i, { topicId: e.target.value })}>
                      <option value="">No topic</option>{syllabus.map((t) => <option key={t.topic_id} value={t.topic_id}>{t.name}</option>)}
                    </select></td>
                    <td className="py-1 pr-2"><input className="input min-w-[14rem]" maxLength={200} aria-label={`What is taught in class ${i + 1}`} value={r.title} onChange={(e) => setRow(i, { title: e.target.value })} /></td>
                    <td className="py-1 pr-2"><select className="input !w-36" aria-label={`Status of class ${i + 1}`} value={r.status} onChange={(e) => setRow(i, { status: e.target.value })}>
                      {['planned', 'in_progress', 'done'].map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
                    </select></td>
                    <td className="py-2"><button type="button" className="text-destructive" aria-label={`Remove class ${i + 1}`} onClick={() => setRows(rows.filter((_, k) => k !== i))}>×</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost" onClick={() => setRows([...rows, { key: Date.now(), classDate: rows[rows.length - 1]?.classDate || opt.startDate, topicId: '', title: '', status: 'planned' }])}>Add a row</button>
            <button type="button" className="btn-primary" disabled={busy || !rows.length} onClick={save}>{busy ? 'Saving…' : `Save class plan (${rows.length})`}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function PlanForm({ batch, syllabus, staff, me, initial, onSubmit, onCancel, submitLabel }) {
  const [f, setF] = useState(initial);
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault(); setErr(null);
    try {
      await onSubmit({ classDate: f.classDate, topicId: f.topicId ? Number(f.topicId) : null, title: f.title, notes: f.notes, teacherId: f.teacherId ? Number(f.teacherId) : me, section: f.section || null });
    } catch (x) { setErr(x.message); }
  }
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="sm:col-span-2 lg:col-span-4"><ErrorNote error={err} /></div>
      <div><label className="label" htmlFor="pd">Date</label><input id="pd" type="date" className="input" value={f.classDate} onChange={set('classDate')} required /></div>
      <div className="lg:col-span-2"><label className="label" htmlFor="pt">Topic</label>
        <select id="pt" className="input" value={f.topicId} onChange={set('topicId')}>
          <option value="">No topic (write below)</option>
          {syllabus.map((t) => <option key={t.topic_id} value={t.topic_id}>{t.subject} · {t.name}{t.covered_on ? ' ✓' : ''}</option>)}
        </select></div>
      <div><label className="label" htmlFor="pteach">Teacher</label>
        <select id="pteach" className="input" value={f.teacherId} onChange={set('teacherId')}>
          {staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select></div>
      <div className="lg:col-span-2"><label className="label" htmlFor="ptitle">What is taught (blank = topic name)</label><input id="ptitle" className="input" maxLength={200} value={f.title} onChange={set('title')} placeholder="e.g. Successive % change, 10 questions" /></div>
      {(batch.sections || []).length > 0 ? (
        <div><label className="label" htmlFor="psec">For</label>
          <select id="psec" className="input" value={f.section} onChange={set('section')}>
            <option value="">Whole batch</option>{batch.sections.map((x) => <option key={x} value={x}>Section {x}</option>)}
          </select></div>
      ) : <div />}
      <div className="sm:col-span-2 lg:col-span-4"><label className="label" htmlFor="pn">Notes (homework, pages…)</label><input id="pn" className="input" maxLength={2000} value={f.notes} onChange={set('notes')} /></div>
      <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
        <button className="btn-primary">{submitLabel}</button>
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

export default function BatchSyllabus() {
  const { id } = useParams();
  const s = getSession();
  const lead = ['owner', 'academic_head'].includes(s.role);
  const [data, error, reload] = useApi(() => Promise.all([
    api(`/centre/batches/${id}`), api(`/classes/batches/${id}/syllabus`), api(`/classes/batches/${id}/plans`), api('/syllabus/topics'), api('/centre/staff'), api('/auth/me'),
  ]), [id]);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editPlan, setEditPlan] = useState(null);
  const [showPast, setShowPast] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [err, setErr] = useState(null);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const [{ batch, teachers }, syl, { plans }, { topics }, { staff }, me] = data;
  const myId = me.user?.id ?? staff.find((u) => u.email === me.user?.email)?.id ?? staff[0]?.id;
  const today = todayIST();
  const upcoming = plans.filter((p) => p.class_date >= today || p.status === 'planned' || p.status === 'in_progress');
  const past = plans.filter((p) => !upcoming.includes(p)).reverse();
  async function act(fn) { setErr(null); try { await fn(); reload(); } catch (x) { setErr(x.message); } }
  // Teacher dropdowns list only the teachers ticked on this batch; if none are
  // ticked yet, every staff member (so a plan can still be made).
  const teacherOptions = teachers.length ? teachers : staff;
  const withTeacher = (id) => (id == null || teacherOptions.some((u) => u.id === id) ? teacherOptions
    : [...teacherOptions, staff.find((u) => u.id === id) || { id, name: 'Current teacher' }]);
  const defaultTeacher = s.role === 'teacher' && teacherOptions.some((u) => u.id === myId) ? myId : (teacherOptions[0]?.id ?? myId);
  const setStatus = (p, status) => act(() => api(`/classes/plans/${p.id}`, { method: 'PATCH', body: { status } }));
  const blank = { classDate: today, topicId: syl.topics.find((t) => !t.covered_on && !t.planned_on)?.topic_id ?? '', title: '', notes: '', teacherId: String(defaultTeacher ?? ''), section: '' };

  const Row = ({ p }) => (
    <tr className={`border-t border-border align-top ${p.status === 'cancelled' ? 'opacity-50' : ''}`}>
      <td className="whitespace-nowrap py-2 pr-3">{nice(p.class_date)}{p.section ? <div className="text-xs text-ink-soft">Section {p.section}</div> : null}</td>
      <td className="py-2 pr-3">{p.subject || '–'}</td>
      <td className="py-2 pr-3">{p.topic || '–'}</td>
      <td className="py-2 pr-3"><div className="font-medium">{p.title}</div>{p.notes && <div className="text-xs text-ink-soft">{p.notes}</div>}</td>
      <td className="py-2 pr-3 text-ink-soft">{p.teacher || '–'}</td>
      <td className="py-1 pr-3">
        <select className={`input !w-36 ${STATUS_STYLE[p.status]}`} aria-label={`Status of ${p.title}`} value={p.status} onChange={(e) => setStatus(p, e.target.value)}>
          {['planned', 'in_progress', 'done', 'cancelled'].map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}
        </select>
      </td>
      <td className="whitespace-nowrap py-2 text-sm font-semibold">
        <button className="mr-3 text-terracotta" onClick={() => setEditPlan(p)}>Edit</button>
        <button className="text-destructive" onClick={async () => (await confirmDialog('Delete this class from the plan?')) && act(() => api(`/classes/plans/${p.id}`, { method: 'DELETE' }))}>Delete</button>
      </td>
    </tr>
  );
  const Table = ({ list }) => (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-ink-soft"><th className="py-2 pr-3">Date</th><th className="pr-3">Subject</th><th className="pr-3">Topic</th><th className="pr-3">What is taught</th><th className="pr-3">Teacher</th><th className="pr-3">Status</th><th /></tr></thead>
        <tbody>{list.map((p) => <Row key={p.id} p={p} />)}</tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-6">
      <div><Link to={`/batch/${id}`} className="text-sm text-ink-soft">← {batch.name}</Link><h1 className="h1">Syllabus & class plan</h1></div>
      <ErrorNote error={err} />

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">Syllabus</h2>
          {lead && !editing && <button className="btn-ghost" onClick={() => setEditing(true)}>{syl.topics.length ? 'Edit syllabus' : 'Upload syllabus'}</button>}
        </div>
        {syl.coverage.total > 0 && (
          <div className="space-y-1 text-sm">
            <div className="flex justify-between"><span>Covered: {syl.coverage.done} of {syl.coverage.total} topics</span><strong>{syl.coverage.pct}%</strong></div>
            <Bar value={syl.coverage.pct} />
          </div>
        )}
        {editing ? (
          <SyllabusEditor batchId={id} current={syl.topics} allTopics={topics} onClose={() => setEditing(false)}
            onSaved={(r) => { setEditing(false); if (r.topics?.some((t) => !t.covered_on && !t.planned_on)) setPlanning(true); reload(); }} />
        ) : syl.topics.length ? (
          <ol className="grid gap-x-6 text-sm sm:grid-cols-2">
            {syl.topics.map((t, i) => (
              <li key={t.topic_id} className="flex items-start justify-between gap-2 border-b border-border py-1.5">
                <span><span className="mr-2 text-ink-soft">{i + 1}.</span>{t.subject} · {t.name}{t.description && <span className="block pl-5 text-xs text-ink-soft">{t.description}</span>}</span>
                <span className="whitespace-nowrap text-xs">{t.covered_on ? <span className="text-green-700">✓ {nice(t.covered_on)}</span> : t.planned_on ? <span className="text-ink-soft">planned {nice(t.planned_on)}</span> : <span className="text-ink-soft">not yet</span>}</span>
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-ink-soft">{lead ? 'No syllabus yet. Upload the topics in teaching order.' : 'No syllabus yet. The owner or academic head uploads it.'}</p>}
      </section>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">Class plan</h2>
          {!adding && !editPlan && !planning && (
            <div className="flex flex-wrap gap-2">
              {syl.topics.length > 0 && <button className="btn-primary" onClick={() => setPlanning(true)}>Make class plan with AI</button>}
              <button className="btn-ghost" onClick={() => setAdding(true)}>Plan one class</button>
            </div>
          )}
        </div>
        {planning && (
          <PlanGenerator batch={batch} syllabus={syl.topics} staff={teacherOptions} defaultTeacher={defaultTeacher}
            onClose={() => setPlanning(false)} onSaved={() => { setPlanning(false); reload(); }} />
        )}
        {adding && (
          <div className="rounded-lg border border-border p-4">
            <PlanForm batch={batch} syllabus={syl.topics} staff={teacherOptions} me={defaultTeacher} initial={blank} submitLabel="Add to plan" onCancel={() => setAdding(false)}
              onSubmit={async (b) => { await api(`/classes/batches/${id}/plans`, { method: 'POST', body: b }); setAdding(false); reload(); }} />
          </div>
        )}
        {editPlan && (
          <div className="rounded-lg border border-border p-4">
            <PlanForm batch={batch} syllabus={syl.topics} staff={withTeacher(editPlan.teacher_id)} me={editPlan.teacher_id ?? defaultTeacher} submitLabel="Save"
              initial={{ classDate: editPlan.class_date, topicId: editPlan.topic_id ?? '', title: editPlan.title, notes: editPlan.notes || '', teacherId: String(editPlan.teacher_id ?? ''), section: editPlan.section || '' }}
              onCancel={() => setEditPlan(null)}
              onSubmit={async (b) => { await api(`/classes/plans/${editPlan.id}`, { method: 'PATCH', body: b }); setEditPlan(null); reload(); }} />
          </div>
        )}
        {upcoming.length ? <Table list={upcoming} />
          : <p className="text-sm text-ink-soft">Nothing planned. Make the plan from the syllabus; teachers see theirs on the Batches page (My classes) and by sending CLASSES on WhatsApp.</p>}
        {past.length > 0 && (
          <div>
            <button className="text-sm font-semibold text-terracotta" onClick={() => setShowPast(!showPast)}>{showPast ? 'Hide' : 'Show'} past classes ({past.length})</button>
            {showPast && <Table list={past} />}
          </div>
        )}
      </section>
    </div>
  );
}
