import { useState } from 'react';
import { api } from '../../api.js';
import { ErrorNote, Loading, useApi } from '../../components/ui.jsx';
import { confirmDialog } from '../../components/confirm.jsx';

// The Claude API key used for the AI features (next-class plan wording,
// practice hints) of every centre on the AI plan. Stored encrypted; only a
// short hint is ever shown again. Without a key, the app uses plain templates.
export default function AdminSettings() {
  const [data, error, reload] = useApi(() => api('/admin/settings/ai'));
  const [key, setKey] = useState('');
  const [model, setModel] = useState(null);
  const [err, setErr] = useState(null);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(null);

  async function run(what, fn) {
    setErr(null); setNote(null); setBusy(what);
    try { await fn(); } catch (x) { setErr(x.message); } finally { setBusy(null); }
  }
  const save = (e) => {
    e.preventDefault();
    run('save', async () => {
      const r = await api('/admin/settings/ai', { method: 'PUT', body: { ...(key.trim() ? { apiKey: key.trim() } : {}), model: model ?? data.model } });
      setKey(''); setModel(null); reload();
      setNote(r.check && !r.check.ok
        ? `Saved, but the check call did not go through: ${r.check.error}. Press "Test" again in a minute.`
        : 'Saved. Claude is working.');
    });
  };
  const test = () => run('test', async () => {
    const r = await api('/admin/settings/ai/test', { method: 'POST' });
    if (r.ok) setNote('Test passed: Claude answered with this key and model.'); else setErr(r.error);
  });
  const remove = async () => (await confirmDialog('Remove the saved Claude API key? AI features fall back to plain templates (or the server key, if one is set).'))
    && run('remove', async () => { await api('/admin/settings/ai', { method: 'DELETE' }); reload(); setNote('Key removed.'); });

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const source = data.source === 'panel' ? 'saved here' : data.source === 'server' ? 'from the server (.env ANTHROPIC_API_KEY)' : null;
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="h1">Claude AI</h1>
        <p className="text-sm text-ink-soft">One Claude API key for all centres. It is used to word the next-class plan and practice hints for centres on the AI plan, within each centre's daily AI limit. Without a key, the app uses plain templates and nothing breaks.</p>
      </div>

      <section className="card space-y-2 text-sm">
        <h2 className="h2">Status</h2>
        {data.configured
          ? <p><span className="mr-2 rounded bg-joy-leaf/20 px-2 py-0.5 font-semibold text-green-800">Connected</span>Key <code>{data.hint}</code>, {source}{data.updated_at ? `, updated ${new Date(data.updated_at).toLocaleString('en-IN')}` : ''}.</p>
          : <p><span className="mr-2 rounded bg-destructive/10 px-2 py-0.5 font-semibold text-destructive">Not set</span>AI features use plain templates.</p>}
        <p>Model: <code>{data.model}</code></p>
        <div className="flex flex-wrap gap-2 pt-1">
          {data.configured && <button className="btn-ghost" disabled={!!busy} onClick={test}>{busy === 'test' ? 'Testing…' : 'Test'}</button>}
          {data.source === 'panel' && <button className="btn-ghost text-destructive" disabled={!!busy} onClick={remove}>Remove key</button>}
        </div>
      </section>

      <form onSubmit={save} className="card space-y-3">
        <h2 className="h2">{data.configured ? 'Change key or model' : 'Add the Claude API key'}</h2>
        <ErrorNote error={err} />
        {note && <p className="rounded-lg bg-secondary px-3 py-2 text-sm">{note}</p>}
        <div>
          <label className="label" htmlFor="ak">Claude API key</label>
          <input id="ak" className="input font-mono" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)}
            placeholder={data.configured ? 'Leave blank to keep the current key' : 'sk-ant-…'} required={!data.configured} />
          <p className="mt-1 text-xs text-ink-soft">From the Claude Console (console.anthropic.com → API keys). It is checked with Claude before saving and stored encrypted; it is never shown again.</p>
        </div>
        <div>
          <label className="label" htmlFor="am">Model</label>
          <input id="am" className="input font-mono" value={model ?? data.model} onChange={(e) => setModel(e.target.value)} placeholder={data.default_model} />
          <p className="mt-1 text-xs text-ink-soft">Default: <code>{data.default_model}</code>. A smaller model (e.g. a Haiku model) costs less.</p>
        </div>
        <button className="btn-primary" disabled={!!busy}>{busy === 'save' ? 'Checking with Claude…' : 'Save'}</button>
      </form>
    </div>
  );
}
