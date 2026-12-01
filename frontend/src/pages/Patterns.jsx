import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getSession } from '../api.js';
import { ErrorNote, Loading, useApi } from '../components/ui.jsx';

// The centre's own exam patterns (marking + time + sections), next to the
// shared ones the Waynur team keeps up to date. Owner / academic head edit;
// teachers can see them. A batch picks one; tests already made keep their marks.

const readSections = (textValue) => textValue.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const m = l.match(/^(.+?)\s*[:\-–]\s*(\d+)$/);
  if (!m) throw new Error(`Write sections as "Subject: 25". Could not read "${l}"`);
  return { subject: m[1], questions: Number(m[2]) };
});
const writeSections = (list) => (list || []).map((s) => `${s.subject}: ${s.questions}`).join('\n');
const marks = (p) => `+${Number(p.marks_correct)} / −${Number(p.marks_wrong)}`;

function PatternForm({ initial, onSubmit, onCancel, submitLabel, withCode }) {
  const [f, setF] = useState(initial);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault(); setErr(null);
    try {
      const sections = readSections(f.sections);
      setBusy(true);
      await onSubmit({ ...f, sections });
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
      <div className="sm:col-span-3"><ErrorNote error={err} /></div>
      {withCode && <div><label className="label" htmlFor="pc">Short code</label><input id="pc" className="input" value={f.code} onChange={set('code')} placeholder="CDAC-MOCK" maxLength={40} required /></div>}
      <div className={withCode ? '' : 'sm:col-span-2'}><label className="label" htmlFor="pn">Name</label><input id="pn" className="input" value={f.name} onChange={set('name')} placeholder="e.g. Our weekly mock" maxLength={120} required /></div>
      {withCode && <div><label className="label" htmlFor="pv">Version</label><input id="pv" className="input" value={f.version} onChange={set('version')} maxLength={20} required /></div>}
      <div><label className="label" htmlFor="pd">Minutes</label><input id="pd" className="input" type="number" min="1" value={f.durationMin} onChange={set('durationMin')} required /></div>
      <div><label className="label" htmlFor="pm">Marks per correct answer</label><input id="pm" className="input" type="number" min="0.25" step="0.01" value={f.marksCorrect} onChange={set('marksCorrect')} required /></div>
      <div><label className="label" htmlFor="pw">Marks cut per wrong answer</label><input id="pw" className="input" type="number" min="0" step="0.01" value={f.marksWrong} onChange={set('marksWrong')} required /></div>
      <div className="sm:col-span-3"><label className="label" htmlFor="ps">Sections, one per line ("Subject: questions"), optional</label>
        <textarea id="ps" className="input h-24" value={f.sections} onChange={set('sections')} placeholder={'Reasoning: 25\nGeneral Awareness: 25'} /></div>
      <div className="flex gap-2 sm:col-span-3">
        <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function OwnPattern({ p, lead, onChanged }) {
  const [edit, setEdit] = useState(false);
  const [err, setErr] = useState(null);
  async function remove() {
    if (!window.confirm(`Delete the pattern "${p.name}"?`)) return;
    setErr(null);
    try { await api(`/syllabus/exam-patterns/${p.id}`, { method: 'DELETE' }); onChanged(); } catch (x) { setErr(x.message); }
  }
  if (edit) {
    return (
      <li className="py-4">
        <h3 className="mb-3 font-semibold">{p.code} · {p.version}</h3>
        <PatternForm
          initial={{ name: p.name, durationMin: p.duration_min, marksCorrect: Number(p.marks_correct), marksWrong: Number(p.marks_wrong), sections: writeSections(p.sections) }}
          submitLabel="Save" onCancel={() => setEdit(false)}
          onSubmit={async (f) => { await api(`/syllabus/exam-patterns/${p.id}`, { method: 'PATCH', body: f }); setEdit(false); onChanged(); }} />
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div>
        <div className="font-semibold">{p.name} <span className="text-sm font-normal text-ink-soft">({p.code} · {p.version})</span></div>
        <div className="text-sm text-ink-soft">{p.duration_min} min · {marks(p)}{p.sections?.length ? ` · ${p.sections.map((s) => `${s.subject} ${s.questions}`).join(', ')}` : ''}</div>
        <div className="text-xs text-ink-soft">{p.batches ? `Used by ${p.batches} batch${p.batches > 1 ? 'es' : ''}` : 'Not used by any batch yet'}</div>
        <ErrorNote error={err} />
      </div>
      {lead && (
        <div className="flex gap-3 text-sm font-semibold">
          <button className="text-terracotta" onClick={() => setEdit(true)}>Edit</button>
          <button className="text-destructive" onClick={remove}>Delete</button>
        </div>
      )}
    </li>
  );
}

export default function Patterns() {
  const lead = ['owner', 'academic_head'].includes(getSession().role);
  const [data, error, reload] = useApi(() => api('/syllabus/exam-patterns'));
  const [adding, setAdding] = useState(false);
  const [copyOf, setCopyOf] = useState(null);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const own = data.patterns.filter((p) => !p.shared);
  const shared = data.patterns.filter((p) => p.shared);
  const blank = { code: '', name: '', version: String(new Date().getFullYear()), durationMin: 60, marksCorrect: 1, marksWrong: 0, sections: '' };
  const fromShared = (p) => ({ code: `${p.code}-OWN`.slice(0, 40), name: `${p.name} (our marking)`, version: p.version, durationMin: p.duration_min,
    marksCorrect: Number(p.marks_correct), marksWrong: Number(p.marks_wrong), sections: writeSections(p.sections) });
  const showForm = adding || copyOf;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="h1">Exam patterns</h1>
        <p className="text-sm text-ink-soft">The marking a batch's tests follow: time, marks per correct answer, negative marking, and sections. Pick one for each batch on its page. Changing a pattern only affects new tests.</p>
      </div>

      <section className="card">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">Your centre's patterns</h2>
          {lead && !showForm && <button className="btn-primary" onClick={() => setAdding(true)}>New pattern</button>}
        </div>
        {showForm && (
          <div className="mb-4 rounded-lg border border-border p-4">
            <h3 className="mb-3 font-semibold">{copyOf ? `New pattern based on ${copyOf.name}` : 'New pattern'}</h3>
            <PatternForm key={copyOf?.id ?? 'new'} withCode initial={copyOf ? fromShared(copyOf) : blank} submitLabel="Add pattern"
              onCancel={() => { setAdding(false); setCopyOf(null); }}
              onSubmit={async (f) => { await api('/syllabus/exam-patterns', { method: 'POST', body: f }); setAdding(false); setCopyOf(null); reload(); }} />
          </div>
        )}
        {own.length ? <ul className="divide-y divide-border">{own.map((p) => <OwnPattern key={p.id} p={p} lead={lead} onChanged={reload} />)}</ul>
          : <p className="text-sm text-ink-soft">None yet.{lead ? ' Add your own, or copy a shared one below and change its marking.' : ' The owner or academic head can add them.'}</p>}
      </section>

      <section className="card">
        <h2 className="h2 mb-1">Shared patterns</h2>
        <p className="mb-2 text-sm text-ink-soft">Kept up to date by Waynur from the official notifications.</p>
        <ul className="divide-y divide-border">
          {shared.map((p) => (
            <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div>
                <div className="font-semibold">{p.name} <span className="text-sm font-normal text-ink-soft">({p.version})</span></div>
                <div className="text-sm text-ink-soft">{p.duration_min} min · {marks(p)}{p.batches ? ` · used by ${p.batches} of your batches` : ''}</div>
              </div>
              {lead && <button className="text-sm font-semibold text-terracotta" onClick={() => { setAdding(false); setCopyOf(p); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Copy and change</button>}
            </li>
          ))}
        </ul>
      </section>
      <p className="text-sm text-ink-soft"><Link to="/" className="text-terracotta">← Batches</Link></p>
    </div>
  );
}
