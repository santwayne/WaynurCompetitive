import { useEffect, useRef, useState } from 'react';

// In-page "Are you sure?" box. The browser's window.confirm() is silently blocked
// (treated as Cancel) in WhatsApp's in-app browser on iPhone, and in some embedded
// browsers, so buttons that asked with it did nothing there.
//
//   if (!(await confirmDialog('Delete this class?'))) return;
//
// <ConfirmHost /> is mounted once in main.jsx.

let open = null;

/** Shows the question with OK / Cancel buttons; resolves true for OK, false for Cancel. */
export function confirmDialog(message, { ok = 'Yes', cancel = 'Cancel' } = {}) {
  if (!open) return Promise.resolve(false);
  return new Promise((resolve) => open({ message, ok, cancel, resolve }));
}

export function ConfirmHost() {
  const [q, setQ] = useState(null);
  const okRef = useRef(null);
  useEffect(() => { open = setQ; return () => { open = null; }; }, []);
  useEffect(() => { if (q) okRef.current?.focus(); }, [q]);
  if (!q) return null;
  const done = (v) => { setQ(null); q.resolve(v); };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onKeyDown={(e) => { if (e.key === 'Escape') done(false); }}>
      <div className="card w-full max-w-sm space-y-4" role="alertdialog" aria-modal="true" aria-label={q.message}>
        <p className="text-sm font-medium">{q.message}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={() => done(false)}>{q.cancel}</button>
          <button type="button" ref={okRef} className="btn-primary" onClick={() => done(true)}>{q.ok}</button>
        </div>
      </div>
    </div>
  );
}
