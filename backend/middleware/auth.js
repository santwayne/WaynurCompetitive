import jwt from 'jsonwebtoken';
import pool from '../config/db.js';

// Same idea as Waynur's requireAuth: the JWT says who you are and which
// centre you belong to, so centre_id is never taken from the request body.
// Token payload: { kind: 'staff', user_id, centre_id, role }
//             or { kind: 'student', student_id, centre_id }

// A TTL in .env written without a unit ("72") would be read by jsonwebtoken
// as 72 MILLISECONDS, so every link would be expired the moment it is made.
// Plain numbers are read as hours; anything shorter than 5 minutes falls back
// to the default.
export function readTtl(v, fallback) {
  const s = String(v ?? '').trim();
  if (!s) return fallback;
  if (/^\d+$/.test(s)) return `${s}h`;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?|d|days?)$/i);
  if (!m) {
    console.warn(`[auth] Could not read the time "${s}"; using ${fallback}`);
    return fallback;
  }
  const unit = m[2][0].toLowerCase();
  const secs = Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[unit];
  if (secs < 300) {
    console.warn(`[auth] "${s}" is too short for a login; using ${fallback}`);
    return fallback;
  }
  return `${Math.round(secs)}s`;
}

const TOKEN_TTL = readTtl(process.env.TOKEN_TTL, '12h');

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET must be set (32+ characters)');
  return s;
}

export function signToken(payload) {
  return jwt.sign(payload, secret(), { expiresIn: TOKEN_TTL });
}

// WhatsApp links open the app already logged in as that student, straight
// at a test or practice set. They only work for 72 hours and only for that
// one student; a forwarded link gives no more than the student had.
// The link is NOT used up when opened: WhatsApp and iPhones fetch links in
// the background for previews, and that must never spend the student's link.
// (A preview only loads the page; the login itself is a POST made by the
// page's script, which a preview does not run.)
const MAGIC_TTL = readTtl(process.env.MAGIC_LINK_TTL, '72h');
export function signMagic({ student_id, centre_id, path }) {
  return jwt.sign({ kind: 'magic', student_id, centre_id, path }, secret(), { expiresIn: MAGIC_TTL });
}

export class MagicLinkError extends Error {
  constructor(reason, message, extra = {}) {
    super(message);
    this.reason = reason;
    Object.assign(this, extra);
  }
}

/** Checks a WhatsApp link. Throws MagicLinkError with .reason = expired | bad_signature | malformed | not_a_link. */
export function verifyMagic(token) {
  const raw = String(token || '').trim();
  if (!raw) throw new MagicLinkError('malformed', 'empty token');
  let p;
  try {
    p = jwt.verify(raw, secret(), { algorithms: ['HS256'] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      const d = jwt.decode(raw) || {};
      throw new MagicLinkError('expired', err.message, { expiredAt: err.expiredAt, issuedAt: d.iat ? new Date(d.iat * 1000) : null, payload: d });
    }
    if (err.message === 'invalid signature') throw new MagicLinkError('bad_signature', err.message, { payload: jwt.decode(raw) || {} });
    throw new MagicLinkError('malformed', err.message);
  }
  if (p.kind !== 'magic') throw new MagicLinkError('not_a_link', `token kind ${p.kind}`, { payload: p });
  return p;
}

// Shared check for staff/student tokens: centre active and its plan not expired.
export async function centreBlock(centreId) {
  const { rows } = await pool.query('SELECT status, valid_until < current_date AS expired FROM centres WHERE id = $1', [centreId]);
  if (!rows.length || rows[0].status !== 'active') return 'This centre is suspended. Please contact Waynur.';
  if (rows[0].expired) return "This centre's plan has ended. Please contact Waynur to renew.";
  return null;
}

const PASSWORD_FREE_PATHS = ['/api/auth/change-password', '/api/auth/me'];

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in' });
  let payload;
  try {
    payload = jwt.verify(token, secret(), { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Your session has ended, please log in again' });
  }
  try {
    if (payload.kind === 'super_admin') {
      const a = await pool.query('SELECT 1 FROM super_admins WHERE id = $1', [payload.admin_id]);
      if (!a.rowCount) return res.status(401).json({ error: 'Invalid session' });
      req.user = payload;
      return next();
    }
    const blocked = await centreBlock(payload.centre_id);
    if (blocked) return res.status(403).json({ error: blocked });
    if (payload.kind === 'staff') {
      const u = await pool.query('SELECT active, must_change_password, role FROM users WHERE id = $1 AND centre_id = $2', [payload.user_id, payload.centre_id]);
      if (!u.rows[0]?.active) return res.status(401).json({ error: 'This account is not active' });
      // A password set by someone else must be changed before anything else.
      if (u.rows[0].must_change_password && !PASSWORD_FREE_PATHS.includes(req.originalUrl.split('?')[0])) {
        return res.status(403).json({ error: 'Please set your own password first.', code: 'must_change_password' });
      }
      // The role is read fresh, so a changed role applies without logging in again.
      payload.role = u.rows[0].role;
    } else if (payload.kind === 'student') {
      const s = await pool.query('SELECT active FROM students WHERE id = $1 AND centre_id = $2', [payload.student_id, payload.centre_id]);
      if (!s.rows[0]?.active) return res.status(401).json({ error: 'This account is not active' });
    } else {
      return res.status(401).json({ error: 'Invalid session' });
    }
  } catch (err) {
    return next(err);
  }
  req.user = payload;
  next();
}

export function requireStaff(req, res, next) {
  if (req.user?.kind !== 'staff') return res.status(403).json({ error: 'Teacher login required' });
  next();
}

// Owner / academic head: centre set-up, staff, approving questions.
export function requireLead(req, res, next) {
  if (req.user?.kind !== 'staff' || !['owner', 'academic_head'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Owner or academic head only' });
  }
  next();
}

// Owner only: staff accounts and their WhatsApp numbers.
export function requireOwner(req, res, next) {
  if (req.user?.kind !== 'staff' || req.user.role !== 'owner') {
    return res.status(403).json({ error: 'Only the owner can do this' });
  }
  next();
}

export function requireSuperAdmin(req, res, next) {
  if (req.user?.kind !== 'super_admin') return res.status(403).json({ error: 'Super Admin only' });
  next();
}

export function requireStudent(req, res, next) {
  if (req.user?.kind !== 'student') return res.status(403).json({ error: 'Student login required' });
  next();
}
