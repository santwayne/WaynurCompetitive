import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { BookOpen, Building2, FileText, GraduationCap, LayoutGrid, LogOut, MessageCircle, Settings, UserRound, Users } from 'lucide-react';
import { getSession, setSession } from './api.js';
import { inApp } from './native.js';
import { InstituteBrand, PoweredBy, WaynurLogo, useBranding } from './components/brand.jsx';
import Profile from './pages/Profile.jsx';
import CentreSettings from './pages/CentreSettings.jsx';
import Login from './pages/Login.jsx';
import Signup from './pages/Signup.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Batch from './pages/Batch.jsx';
import NewTest from './pages/NewTest.jsx';
import BatchSyllabus from './pages/BatchSyllabus.jsx';
import BatchAttendance from './pages/BatchAttendance.jsx';
import BatchProgress from './pages/BatchProgress.jsx';
import TestPage from './pages/TestPage.jsx';
import Questions from './pages/Questions.jsx';
import Patterns from './pages/Patterns.jsx';
import Staff from './pages/Staff.jsx';
import StudentHome from './pages/StudentHome.jsx';
import TakeTest from './pages/TakeTest.jsx';
import Result from './pages/Result.jsx';
import Practice from './pages/Practice.jsx';
import WhatsApp from './pages/WhatsApp.jsx';
import Magic from './pages/Magic.jsx';
import AppStart from './pages/AppStart.jsx';
import ChangePassword from './pages/ChangePassword.jsx';
import AdminLogin from './pages/admin/AdminLogin.jsx';
import AdminHome from './pages/admin/AdminHome.jsx';
import AdminCentre from './pages/admin/AdminCentre.jsx';
import AdminPatterns from './pages/admin/AdminPatterns.jsx';
import AdminTemplates from './pages/admin/AdminTemplates.jsx';
import AdminSettings from './pages/admin/AdminSettings.jsx';

// One layout for every role after login. Header and footer keep clear of the
// phone's status bar / notch and the navigation bar (safe-area padding), so on
// the Android app the header no longer runs under the status bar and the last
// row is not hidden behind the back / home buttons.
function Shell({ links, children }) {
  const s = getSession();
  const nav = useNavigate();
  const brand = useBranding();
  const admin = s?.kind === 'super_admin';
  const logout = () => { setSession(null); nav(admin ? '/admin/login' : inApp() ? '/app' : '/login'); };
  const initials = (s?.name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const linkClass = ({ isActive }) => `flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 font-medium ${isActive ? 'bg-secondary text-ink' : 'text-ink-soft hover:bg-secondary'}`;
  const navLinks = links.map(({ to, label, icon: Icon }) => (
    <NavLink key={to} to={to} end={to === '/' || to === '/admin'} className={linkClass}>
      <Icon size={16} aria-hidden="true" />{label}
    </NavLink>
  ));
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-border bg-card pt-safe">
        <div className="mx-auto flex max-w-7xl items-center gap-4 px-safe py-2.5">
          {admin ? (
            <div className="flex items-center gap-2"><WaynurLogo /><span className="rounded bg-ink px-1.5 py-0.5 text-xs text-card">Super Admin</span></div>
          ) : (
            <InstituteBrand centre={brand.centre} logoUrl={brand.logoUrl} />
          )}
          <nav aria-label="Main" className="hidden flex-nowrap gap-1 text-sm xl:flex">{navLinks}</nav>
          <div className="ml-auto flex shrink-0 items-center gap-2 text-sm text-ink-soft">
            {admin ? <span className="hidden sm:inline">{s?.name}</span> : (
              <NavLink to="/profile" title="My profile" className={({ isActive }) => `flex items-center gap-2 rounded-full p-0.5 pr-0.5 sm:pr-3 xl:pr-0.5 2xl:pr-3 ${isActive ? 'bg-secondary' : 'hover:bg-secondary'}`}>
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-terracotta text-xs font-semibold text-card">{initials}</span>
                <span className="hidden max-w-[140px] truncate font-medium text-ink sm:inline xl:hidden 2xl:inline">{s?.name}</span>
              </NavLink>
            )}
            <button className="btn-ghost h-9 px-2.5 sm:px-3" onClick={logout} aria-label="Log out">
              <LogOut size={15} aria-hidden="true" /><span className="hidden sm:inline xl:hidden 2xl:inline">Log out</span>
            </button>
          </div>
        </div>
        {/* Phones and smaller screens: the menu is one row that scrolls sideways, under the brand. */}
        {links.length > 1 && (
          <nav aria-label="Main" className="no-scrollbar mx-auto flex max-w-7xl gap-1 overflow-x-auto border-t border-border px-safe py-1.5 text-sm xl:hidden">{navLinks}</nav>
        )}
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-safe py-6">{children}</main>
      <footer className="border-t border-border bg-card pb-safe">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-safe py-3 text-xs text-muted-foreground">
          <span className="truncate">{admin ? 'Waynur team' : brand.centre}</span>
          <PoweredBy />
        </div>
      </footer>
    </div>
  );
}

const STAFF_LINKS = [
  { to: '/', label: 'Batches', icon: LayoutGrid },
  { to: '/questions', label: 'Question bank', icon: BookOpen },
  { to: '/patterns', label: 'Exam patterns', icon: FileText },
  { to: '/staff', label: 'Team', icon: Users },
  { to: '/whatsapp', label: 'WhatsApp', icon: MessageCircle },
];
const ADMIN_LINKS = [
  { to: '/admin', label: 'Centres', icon: Building2 },
  { to: '/admin/patterns', label: 'Exam patterns', icon: FileText },
  { to: '/admin/whatsapp', label: 'WhatsApp set-up', icon: MessageCircle },
  { to: '/admin/settings', label: 'Claude AI', icon: Settings },
];
// Owner only: institute name and logo.
const OWNER_LINKS = [...STAFF_LINKS, { to: '/settings', label: 'Settings', icon: Settings }];
const STUDENT_LINKS = [
  { to: '/', label: 'My tests', icon: GraduationCap },
  { to: '/profile', label: 'Profile', icon: UserRound },
];

export default function App() {
  const s = getSession();
  const { pathname } = useLocation();
  // A WhatsApp link logs the student in, whoever was logged in on this phone before.
  if (pathname.startsWith('/go/')) return <Routes><Route path="/go/:token" element={<Magic />} /></Routes>;
  if (pathname === '/app') return <AppStart />;
  if (pathname.startsWith('/admin') && s?.kind !== 'super_admin') {
    return <Routes><Route path="*" element={<AdminLogin />} /></Routes>;
  }
  if (s?.kind === 'super_admin') {
    return (
      <Shell links={ADMIN_LINKS}>
        <Routes>
          <Route path="/admin" element={<AdminHome />} />
          <Route path="/admin/centres/:id" element={<AdminCentre />} />
          <Route path="/admin/patterns" element={<AdminPatterns />} />
          <Route path="/admin/whatsapp" element={<AdminTemplates />} />
          <Route path="/admin/settings" element={<AdminSettings />} />
          <Route path="*" element={<Navigate to="/admin" />} />
        </Routes>
      </Shell>
    );
  }
  if (!s) {
    return (
      <Routes>
        <Route path="/signup" element={<Signup />} />
        <Route path="/s/:centreCode" element={<Login student />} />
        <Route path="*" element={<Login />} />
      </Routes>
    );
  }
  if (s.kind === 'student') {
    return (
      <Shell links={STUDENT_LINKS}>
        <Routes>
          <Route path="/" element={<StudentHome />} />
          <Route path="/test/:id" element={<TakeTest />} />
          <Route path="/result/:id" element={<Result />} />
          <Route path="/practice/:id" element={<Practice />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </Shell>
    );
  }
  // First login (or after a reset): choose your own password first.
  if (s.mustChange || pathname === '/change-password') return <ChangePassword />;
  return (
    <Shell links={s.role === 'owner' ? OWNER_LINKS : STAFF_LINKS}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/batch/:id" element={<Batch />} />
        <Route path="/batch/:id/new-test" element={<NewTest />} />
        <Route path="/batch/:id/syllabus" element={<BatchSyllabus />} />
        <Route path="/batch/:id/attendance" element={<BatchAttendance />} />
        <Route path="/batch/:id/progress" element={<BatchProgress />} />
        <Route path="/tests/:id" element={<TestPage />} />
        <Route path="/questions" element={<Questions />} />
        <Route path="/patterns" element={<Patterns />} />
        <Route path="/staff" element={<Staff />} />
        <Route path="/whatsapp" element={<WhatsApp />} />
        <Route path="/profile" element={<Profile />} />
        {s.role === 'owner' && <Route path="/settings" element={<CentreSettings />} />}
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </Shell>
  );
}
