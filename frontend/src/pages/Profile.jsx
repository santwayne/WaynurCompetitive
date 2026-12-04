import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Settings } from 'lucide-react';
import { api, updateSession } from '../api.js';
import { ErrorNote, Loading, useApi } from '../components/ui.jsx';
import { InstituteBrand, ROLE_LABEL, brandingChanged } from '../components/brand.jsx';

// "My profile": the same page for Student, Teacher, Academic Head and Owner.
// Name and institute are locked for everyone except the owner (the institute
// name is changed under Settings). A teacher's phone is their WhatsApp number
// for reports and commands, and a student's mobile number is their login, so
// those are set by the owner too.
export default function Profile() {
  const [me, error, reload] = useApi(() => api('/auth/me'));
  if (error) return <ErrorNote error={error} />;
  if (!me) return <Loading />;
  const student = me.kind === 'student';
  const person = student ? me.student : me.user;
  const role = student ? 'student' : person.role;
  const initials = person.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="h1">My profile</h1>
      <section className="card flex flex-wrap items-center gap-4">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-terracotta font-display text-xl font-semibold text-card">{initials}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-xl font-semibold text-ink">{person.name}</div>
          <span className="mt-1 inline-block rounded-full bg-secondary px-2.5 py-0.5 text-xs font-semibold text-ink">{ROLE_LABEL[role]}</span>
        </div>
        <div className="w-full border-t border-border pt-4 sm:w-auto sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
          <InstituteBrand centre={me.centre?.name} logoUrl={me.centre?.logo_url} compact />
        </div>
      </section>
      <Details me={me} onSaved={reload} />
      <PasswordForm student={student} />
    </div>
  );
}

function Locked({ label, value, hint }) {
  return (
    <div>
      <span className="label">{label}<Lock size={12} className="ml-1 inline-block align-[-1px]" aria-label="locked" /></span>
      <div className="input cursor-not-allowed bg-secondary/50 text-ink-soft">{value || '–'}</div>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Details({ me, onSaved }) {
  const student = me.kind === 'student';
  const person = student ? me.student : me.user;
  const owner = !student && person.role === 'owner';
  const [f, setF] = useState({ name: person.name || '', phone: person.phone || '', email: person.email || '', currentPassword: '' });
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setF({ name: person.name || '', phone: person.phone || '', email: person.email || '', currentPassword: '' }), [person.name, person.phone, person.email]);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setOk(null); };
  // Staff log in with their email, so changing it asks for the password.
  const emailChanged = !student && f.email.trim().toLowerCase() !== (person.email || '').toLowerCase();
  const askOwner = 'Only your centre owner can change this.';

  async function save(e) {
    e.preventDefault(); setErr(null); setOk(null); setBusy(true);
    try {
      const body = student ? { email: f.email } : { email: f.email, ...(owner ? { name: f.name, phone: f.phone } : {}), ...(emailChanged ? { currentPassword: f.currentPassword } : {}) };
      const d = await api('/auth/profile', { method: 'PATCH', body });
      const p = d.student || d.user;
      updateSession({ name: p.name });
      if (d.centre) brandingChanged(d.centre);
      setOk('Saved');
      onSaved();
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="card space-y-4">
      <h2 className="h2">Details</h2>
      <ErrorNote error={err} />
      <div className="grid gap-4 sm:grid-cols-2">
        {owner
          ? <div><label className="label" htmlFor="pn">Full name</label><input id="pn" className="input" value={f.name} onChange={set('name')} maxLength={120} required /></div>
          : <Locked label="Full name" value={person.name} hint={student ? 'Set by your centre.' : askOwner} />}
        {owner
          ? <div><label className="label" htmlFor="pp">Phone number (WhatsApp)</label><input id="pp" className="input" inputMode="tel" autoComplete="tel" value={f.phone} onChange={set('phone')} placeholder="10-digit mobile" /></div>
          : <Locked label={student ? 'Mobile number (your login)' : 'Phone number (WhatsApp)'} value={person.phone}
              hint={student ? 'Your centre sends test links to this number.' : askOwner} />}
        <div className={student ? 'sm:col-span-2' : ''}>
          <label className="label" htmlFor="pe">{student ? 'Email (optional)' : 'Email (your login)'}</label>
          <input id="pe" type="email" className="input" autoComplete="email" value={f.email} onChange={set('email')} required={!student} maxLength={200} />
        </div>
        {emailChanged && (
          <div>
            <label className="label" htmlFor="pcp">Current password (to change your login email)</label>
            <input id="pcp" type="password" className="input" autoComplete="current-password" value={f.currentPassword} onChange={set('currentPassword')} required />
          </div>
        )}
        <Locked label="Role" value={ROLE_LABEL[student ? 'student' : person.role]} />
        <div className={emailChanged ? 'sm:col-span-2' : ''}>
          <Locked label="Institute" value={me.centre?.name}
            hint={owner ? null : 'Only the institute admin can change this.'} />
          {owner && <Link to="/settings" className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-terracotta"><Settings size={12} aria-hidden="true" />Change name and logo in Settings</Link>}
        </div>
        {student && person.roll_no && <Locked label="Roll number" value={person.roll_no} />}
      </div>
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button>
        {ok && <span role="status" className="text-sm font-medium text-joy-leaf">{ok}</span>}
      </div>
    </form>
  );
}

function PasswordForm({ student }) {
  const blank = { current: '', next: '', confirm: '' };
  const [f, setF] = useState(blank);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setOk(null); };
  async function save(e) {
    e.preventDefault(); setErr(null); setOk(null);
    if (f.next !== f.confirm) { setErr('The two new passwords do not match'); return; }
    setBusy(true);
    try {
      if (student) await api('/student/password', { method: 'POST', body: { current: f.current, next: f.next } });
      else await api('/auth/change-password', { method: 'POST', body: { currentPassword: f.current, newPassword: f.next } });
      setF(blank); setOk('Password changed');
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  return (
    <form onSubmit={save} className="card space-y-4">
      <h2 className="h2">Change password</h2>
      <ErrorNote error={err} />
      <div className="grid gap-4 sm:grid-cols-3">
        <div><label className="label" htmlFor="cp1">Current password</label><input id="cp1" type="password" className="input" autoComplete="current-password" value={f.current} onChange={set('current')} required /></div>
        <div><label className="label" htmlFor="cp2">New password (8+)</label><input id="cp2" type="password" className="input" autoComplete="new-password" minLength={8} value={f.next} onChange={set('next')} required /></div>
        <div><label className="label" htmlFor="cp3">New password again</label><input id="cp3" type="password" className="input" autoComplete="new-password" minLength={8} value={f.confirm} onChange={set('confirm')} required /></div>
      </div>
      {student && <p className="text-xs text-muted-foreground">First time? Your password is your mobile number, unless your centre gave you another one.</p>}
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
        {ok && <span role="status" className="text-sm font-medium text-joy-leaf">{ok}</span>}
      </div>
    </form>
  );
}
