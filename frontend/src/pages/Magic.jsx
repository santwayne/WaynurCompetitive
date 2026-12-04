import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, setSession } from '../api.js';
import { ErrorNote } from '../components/ui.jsx';
import { WaynurLogo } from '../components/brand.jsx';

// A link from WhatsApp: logs the student in and opens the test / practice.
export default function Magic() {
  const { token } = useParams();
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    // The login happens here (a POST from this page), never on the GET of the
    // link, so WhatsApp / iPhone link previews cannot use the link up.
    api('/auth/magic', { method: 'POST', body: { token } })
      .then((d) => {
        setSession({ token: d.token, kind: 'student', name: d.student.name, centre: d.student.centre.name, centreId: d.student.centre.id, centreCode: d.student.centre.code, logoUrl: d.student.centre.logo_url ?? null });
        if (d.notice) setNotice({ text: d.notice, path: d.path || '/' });
        else window.location.replace(d.path || '/');
      })
      .catch((e) => setError({ text: e.message, login: e.data?.centre_code ? `/s/${e.data.centre_code}` : null }));
  }, [token]);
  return (
    <main className="screen-safe flex min-h-screen items-center justify-center">
      <div className="card w-full max-w-sm space-y-3">
        <WaynurLogo size="lg" />
        {error ? (
          <><ErrorNote error={error.text} />{error.login && <a className="text-sm font-semibold text-terracotta" href={error.login}>Log in with your mobile number</a>}</>
        ) : notice ? (
          <><p className="text-sm">{notice.text}</p><button className="btn-primary" onClick={() => window.location.replace(notice.path)}>Continue</button></>
        ) : <p className="text-sm text-ink-soft">Opening…</p>}
      </div>
    </main>
  );
}
