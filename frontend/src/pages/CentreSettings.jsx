import { useEffect, useState } from 'react';
import { ImageUp, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { ErrorNote, Loading, useApi } from '../components/ui.jsx';
import { InstituteBrand, WaynurLogo, brandingChanged } from '../components/brand.jsx';
import { confirmDialog } from '../components/confirm.jsx';

// Owner settings: the institute name and logo every portal shows after login,
// with "Powered by Waynur Competitive" under it (white-label).
const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const MAX = 2 * 1024 * 1024;

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Could not read the file'));
  r.readAsDataURL(file);
});
const imageSize = (src) => new Promise((resolve) => {
  const img = new Image();
  img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
  img.onerror = () => resolve(null);
  img.src = src;
});

export default function CentreSettings() {
  const [data, error, reload] = useApi(() => api('/centre/settings'));
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="h1">Settings</h1>
        <p className="mt-1 text-sm text-ink-soft">Your institute's name and logo. Students, teachers and the academic head see them after they log in.</p>
      </div>
      <LogoCard centre={data.centre} onSaved={reload} />
      <NameCard centre={data.centre} onSaved={reload} />
    </div>
  );
}

function LogoCard({ centre, onSaved }) {
  const [pending, setPending] = useState(null); // { dataUrl, name, size, dims }
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const preview = pending?.dataUrl || centre.logo_url;

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    setErr(null);
    if (!file) return;
    if (!TYPES.includes(file.type)) { setErr('Choose a PNG, JPG, WEBP or SVG file.'); return; }
    if (file.size > MAX) { setErr(`This file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The logo must be 2 MB or smaller.`); return; }
    try {
      const dataUrl = await readAsDataUrl(file);
      setPending({ dataUrl, name: file.name, size: file.size, dims: await imageSize(dataUrl) });
    } catch (x) { setErr(x.message); }
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      const d = await api('/centre/logo', { method: 'PUT', body: { dataUrl: pending.dataUrl } });
      brandingChanged(d.centre);
      setPending(null);
      onSaved();
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  async function remove() {
    if (!(await confirmDialog('Remove the logo? The app will show your institute name as text instead.', { ok: 'Remove' }))) return;
    setBusy(true); setErr(null);
    try {
      const d = await api('/centre/logo', { method: 'DELETE' });
      brandingChanged(d.centre);
      onSaved();
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  const d = pending?.dims;
  const ratio = d && d.h ? d.w / d.h : null;
  const sizeWarn = d && (d.h < 80 || (ratio && (ratio < 1 || ratio > 6)))
    ? `This image is ${d.w} × ${d.h} px. It will work, but a wide logo (about 4 : 1, at least 400 × 100 px) looks sharpest in the header.` : null;

  return (
    <section className="card space-y-4">
      <h2 className="h2">Institute logo</h2>
      <ErrorNote error={err} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="btn-ghost cursor-pointer">
          <ImageUp size={16} aria-hidden="true" />{centre.logo_url || pending ? 'Choose another logo' : 'Upload logo'}
          <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml" className="sr-only" onChange={pick} disabled={busy} />
        </label>
        {pending && <button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save logo'}</button>}
        {pending && <button className="btn-ghost" onClick={() => { setPending(null); setErr(null); }} disabled={busy}>Cancel</button>}
        {!pending && centre.logo_url && <button className="btn-ghost text-destructive" onClick={remove} disabled={busy}><Trash2 size={16} aria-hidden="true" />Remove logo</button>}
      </div>
      {pending && <p className="text-xs text-ink-soft">{pending.name} · {(pending.size / 1024).toFixed(0)} KB{d ? ` · ${d.w} × ${d.h} px` : ''} · not saved yet</p>}
      {sizeWarn && <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-ink">{sizeWarn}</p>}
      <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
        <li>PNG, JPG, WEBP or SVG, up to 2 MB.</li>
        <li>Best: a wide logo, about 4 : 1 (for example 800 × 200 px), on a transparent or white background.</li>
        <li>No logo? The app shows your institute name as text.</li>
      </ul>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="text-sm font-semibold text-ink">Preview</h3>
        <div className="grid gap-4 md:grid-cols-[1fr_auto]">
          <div>
            <p className="mb-1 text-xs text-muted-foreground">After login (computer)</p>
            <div className="flex items-center gap-4 rounded-lg border border-border bg-card px-4 py-2.5">
              <InstituteBrand centre={centre.name} logoUrl={preview} />
              <div className="ml-auto flex items-center gap-2"><span className="h-7 w-16 rounded bg-secondary" /><span className="h-7 w-7 rounded-full bg-terracotta" /></div>
            </div>
          </div>
          <div>
            <p className="mb-1 text-xs text-muted-foreground">After login (phone)</p>
            <div className="w-56 overflow-hidden rounded-2xl border-4 border-ink/80 bg-background">
              <div className="h-3 bg-card" />
              <div className="flex items-center gap-2 border-b border-border bg-card px-3 pb-2">
                <InstituteBrand centre={centre.name} logoUrl={preview} compact />
                <span className="ml-auto h-6 w-6 shrink-0 rounded-full bg-terracotta" />
              </div>
              <div className="space-y-1.5 p-3"><div className="h-2 w-20 rounded bg-secondary" /><div className="h-10 rounded bg-card" /></div>
            </div>
          </div>
        </div>
        <div>
          <p className="mb-1 text-xs text-muted-foreground">Before login (every user sees only this)</p>
          <div className="inline-flex rounded-lg border border-border bg-card px-4 py-2.5"><WaynurLogo /></div>
        </div>
      </div>
    </section>
  );
}

function NameCard({ centre, onSaved }) {
  const [f, setF] = useState({ name: centre.name || '', city: centre.city || '' });
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setF({ name: centre.name || '', city: centre.city || '' }), [centre.name, centre.city]);
  async function save(e) {
    e.preventDefault(); setBusy(true); setErr(null); setOk(null);
    try {
      const d = await api('/centre/settings', { method: 'PATCH', body: f });
      brandingChanged(d.centre);
      setOk('Saved');
      onSaved();
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  return (
    <form onSubmit={save} className="card space-y-4">
      <h2 className="h2">Institute name</h2>
      <ErrorNote error={err} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div><label className="label" htmlFor="cn">Institute name</label><input id="cn" className="input" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
        <div><label className="label" htmlFor="cc">City</label><input id="cc" className="input" maxLength={80} value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></div>
      </div>
      <p className="text-xs text-muted-foreground">Shown in the header when there is no logo, on profiles, and in WhatsApp messages. Centre code: <strong className="tracking-widest">{centre.code}</strong></p>
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        {ok && <span role="status" className="text-sm font-medium text-joy-leaf">{ok}</span>}
      </div>
    </form>
  );
}
