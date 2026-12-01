import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, getSession } from '../api.js';
import { Bar, ErrorNote, Loading, useApi } from '../components/ui.jsx';

// The batch's syllabus (owner / academic head upload it) and the date-wise
// class plan (teachers plan from the syllabus and mark classes done).

const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const nice = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function SyllabusEditor({ batchId, current, allTopics, onSaved, onClose }) {
  const [order, setOrder] = useState(current.map((t) => t.topic_id));
  const [add, setAdd] = useState('');
  const [pick, setPick] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const byId = new Map(allTopics.map((t) => [t.id, t]));
  const move = (i, d) => { const o = [...order]; [o[i], o[i + d]] = [o[i + d], o[i]]; setOrder(o); };
  async function save() {
    setErr(null); setBusy(true);
    try { await api(`/classes/batches/${batchId}/syllabus`, { method: 'PUT', body: { topicIds: order, add } }); onSaved(); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  }
  const free = allTopics.filter((t) => !order.includes(t.id));
  return (
    <div className="space-y-4">
      <ErrorNote error={err} />
      <ol className="divide-y divide-border rounded-lg border border-border text-sm">
        {order.map((id, i) => (
          <li key={id} className="flex items-center justify-between gap-2 px-3 py-2">
            <span><span className="mr-2 text-ink-soft">{i + 1}.</span>{byId.get(id)?.subject} · <strong>{byId.get(id)?.name}</strong></span>
            <span className="flex gap-2 text-ink-soft">
              <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
              <button type="button" disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
              <button type="button" className="text-destructive" onClick={() => setOrder(order.filter((x) => x !== id))} aria-label="Remove">×</button>
            </span>
          </li>
        ))}
        {!order.length && <li className="px-3 py-2 text-ink-soft">Empty. Add topics below.</li>}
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
      <div>
        <label className="label" htmlFor="newtopics">New topics, one per line as "Subject: Topic" (added at the end, in this order)</label>
        <textarea id="newtopics" className="input h-32" value={add} onChange={(e) => setAdd(e.target.value)} placeholder={'Quantitative Aptitude: Percentages\nQuantitative Aptitude: Profit & Loss\nReasoning: Syllogism'} />
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save syllabus'}</button>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
      </div>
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
  const [err, setErr] = useState(null);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const [{ batch }, syl, { plans }, { topics }, { staff }, me] = data;
  const myId = me.user?.id ?? staff.find((u) => u.email === me.user?.email)?.id ?? staff[0]?.id;
  const today = todayIST();
  const upcoming = plans.filter((p) => p.class_date >= today || p.status === 'planned');
  const past = plans.filter((p) => !upcoming.includes(p)).reverse();
  async function act(fn) { setErr(null); try { await fn(); reload(); } catch (x) { setErr(x.message); } }
  const blank = { classDate: today, topicId: syl.topics.find((t) => !t.covered_on && !t.planned_on)?.topic_id ?? '', title: '', notes: '', teacherId: String(myId ?? ''), section: '' };

  const Row = ({ p }) => (
    <li className={`flex flex-wrap items-start justify-between gap-3 py-3 ${p.status === 'cancelled' ? 'opacity-50' : ''}`}>
      <div>
        <div className="text-sm text-ink-soft">{nice(p.class_date)}{p.section ? ` · Section ${p.section}` : ''} · {p.teacher || 'no teacher'}</div>
        <div className="font-semibold">{p.title}{p.status === 'done' && <span className="ml-2 rounded bg-joy-leaf/20 px-1.5 py-0.5 text-xs text-green-800">Done</span>}{p.status === 'cancelled' && <span className="ml-2 text-xs">(cancelled)</span>}</div>
        {p.notes && <div className="text-sm text-ink-soft">{p.notes}</div>}
      </div>
      <div className="flex flex-wrap gap-3 text-sm font-semibold">
        {p.status === 'planned' && <button className="text-green-700" onClick={() => act(() => api(`/classes/plans/${p.id}`, { method: 'PATCH', body: { status: 'done' } }))}>Mark done</button>}
        {p.status !== 'planned' && <button className="text-ink-soft" onClick={() => act(() => api(`/classes/plans/${p.id}`, { method: 'PATCH', body: { status: 'planned' } }))}>Undo</button>}
        <button className="text-terracotta" onClick={() => setEditPlan(p)}>Edit</button>
        {p.status === 'planned' && <button className="text-ink-soft" onClick={() => act(() => api(`/classes/plans/${p.id}`, { method: 'PATCH', body: { status: 'cancelled' } }))}>Cancel class</button>}
        <button className="text-destructive" onClick={() => window.confirm('Delete this class from the plan?') && act(() => api(`/classes/plans/${p.id}`, { method: 'DELETE' }))}>Delete</button>
      </div>
    </li>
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
          <SyllabusEditor batchId={id} current={syl.topics} allTopics={topics} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />
        ) : syl.topics.length ? (
          <ol className="grid gap-x-6 text-sm sm:grid-cols-2">
            {syl.topics.map((t, i) => (
              <li key={t.topic_id} className="flex justify-between gap-2 border-b border-border py-1.5">
                <span><span className="mr-2 text-ink-soft">{i + 1}.</span>{t.subject} · {t.name}</span>
                <span className="whitespace-nowrap text-xs">{t.covered_on ? <span className="text-green-700">✓ {nice(t.covered_on)}</span> : t.planned_on ? <span className="text-ink-soft">planned {nice(t.planned_on)}</span> : <span className="text-ink-soft">not yet</span>}</span>
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-ink-soft">{lead ? 'No syllabus yet. Upload the topics in teaching order.' : 'No syllabus yet. The owner or academic head uploads it.'}</p>}
      </section>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">Class plan</h2>
          {!adding && !editPlan && <button className="btn-primary" onClick={() => setAdding(true)}>Plan a class</button>}
        </div>
        {adding && (
          <div className="rounded-lg border border-border p-4">
            <PlanForm batch={batch} syllabus={syl.topics} staff={staff} me={myId} initial={blank} submitLabel="Add to plan" onCancel={() => setAdding(false)}
              onSubmit={async (b) => { await api(`/classes/batches/${id}/plans`, { method: 'POST', body: b }); setAdding(false); reload(); }} />
          </div>
        )}
        {editPlan && (
          <div className="rounded-lg border border-border p-4">
            <PlanForm batch={batch} syllabus={syl.topics} staff={staff} me={myId} submitLabel="Save"
              initial={{ classDate: editPlan.class_date, topicId: editPlan.topic_id ?? '', title: editPlan.title, notes: editPlan.notes || '', teacherId: String(editPlan.teacher_id ?? ''), section: editPlan.section || '' }}
              onCancel={() => setEditPlan(null)}
              onSubmit={async (b) => { await api(`/classes/plans/${editPlan.id}`, { method: 'PATCH', body: b }); setEditPlan(null); reload(); }} />
          </div>
        )}
        {upcoming.length ? <ul className="divide-y divide-border">{upcoming.map((p) => <Row key={p.id} p={p} />)}</ul>
          : <p className="text-sm text-ink-soft">Nothing planned. Plan the next classes from the syllabus; teachers see theirs on the Batches page and by sending CLASSES on WhatsApp.</p>}
        {past.length > 0 && (
          <div>
            <button className="text-sm font-semibold text-terracotta" onClick={() => setShowPast(!showPast)}>{showPast ? 'Hide' : 'Show'} past classes ({past.length})</button>
            {showPast && <ul className="divide-y divide-border">{past.map((p) => <Row key={p.id} p={p} />)}</ul>}
          </div>
        )}
      </section>
    </div>
  );
}
