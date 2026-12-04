import { useEffect, useState } from 'react';
import { api, getSession, updateSession } from '../api.js';

// White-label branding.
//  - Before login: only Waynur Competitive (<WaynurLogo />).
//  - After login (every role): the institute's logo, or its name as text when
//    no logo is uploaded, with "Powered by Waynur Competitive" under it
//    (<InstituteBrand />).

/** The Waynur Competitive mark: a rounded tile with a W and a tick. */
export function WaynurMark({ size = 28, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={`shrink-0 ${className}`} aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="oklch(0.60 0.19 38)" />
      <path d="M6.5 10l3.6 12 3.4-9 2.5 6.4" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17.5 17.5l2.6 4.5 6-12" fill="none" stroke="oklch(0.84 0.16 85)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Mark + wordmark. Used on every screen before the user is known. */
export function WaynurLogo({ size = 'md' }) {
  const big = size === 'lg';
  return (
    <div className="flex items-center gap-2">
      <WaynurMark size={big ? 34 : 28} />
      <span className={`font-display font-semibold leading-none text-terracotta ${big ? 'text-xl' : 'text-lg'}`}>
        Waynur <span className="text-ink">Competitive</span>
      </span>
    </div>
  );
}

/** "Powered by [mark] Waynur Competitive", shown under the institute's logo. */
export function PoweredBy({ className = '' }) {
  return (
    <div className={`flex items-center gap-1 whitespace-nowrap text-[10px] leading-none text-muted-foreground ${className}`}>
      <span>Powered by</span>
      <WaynurMark size={12} />
      <span className="font-semibold text-ink-soft">Waynur Competitive</span>
    </div>
  );
}

/** The institute's logo (or name), "Powered by Waynur Competitive" below it. */
export function InstituteBrand({ centre, logoUrl, compact = false }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [logoUrl]);
  const showLogo = logoUrl && !broken;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {showLogo ? (
        <img src={logoUrl} alt={centre || 'Institute logo'} onError={() => setBroken(true)}
          className={`w-auto max-w-[180px] object-contain object-left ${compact ? 'h-7' : 'h-9'} sm:max-w-[220px]`} />
      ) : (
        <span className={`max-w-[220px] truncate font-display font-semibold leading-tight text-ink ${compact ? 'text-base' : 'text-lg'}`} title={centre}>
          {centre || 'Waynur Competitive'}
        </span>
      )}
      <PoweredBy />
    </div>
  );
}

// The header reads the institute name and logo from the saved session at once,
// then refreshes them from the server once per page load, so a new logo or
// name shows up without logging out and in again.
let refresh = null;
export function useBranding() {
  const s = getSession();
  const [b, setB] = useState({ centre: s?.centre, logoUrl: s?.logoUrl ?? null });
  useEffect(() => {
    if (!s || s.kind === 'super_admin') return undefined;
    let live = true;
    refresh ||= api('/auth/me').then((d) => {
      const patch = { centre: d.centre?.name ?? s.centre, logoUrl: d.centre?.logo_url ?? null };
      const n = d.user?.name || d.student?.name;
      if (n) patch.name = n;
      updateSession(patch);
      return patch;
    }).catch(() => { refresh = null; return null; });
    refresh.then((p) => { if (live && p) setB({ centre: p.centre, logoUrl: p.logoUrl }); });
    const onChange = (e) => setB((x) => ({ ...x, ...e.detail }));
    window.addEventListener('wc-branding', onChange);
    return () => { live = false; window.removeEventListener('wc-branding', onChange); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return b;
}

/** After the owner changes the logo or name (or a profile name): update the header now. */
export function brandingChanged(centre) {
  const patch = { centre: centre.name, logoUrl: centre.logo_url ?? null };
  updateSession(patch);
  window.dispatchEvent(new CustomEvent('wc-branding', { detail: patch }));
}

export const ROLE_LABEL = { owner: 'Admin / Owner', academic_head: 'Academic Head', teacher: 'Teacher', student: 'Student' };
