import { Router } from 'express';
import bcrypt from 'bcryptjs';
import pool from '../config/db.js';
import { loginLimiter, magicLinkLimiter, onboardingLimiter } from '../middleware/rateLimit.js';
import crypto from 'crypto';
import { MagicLinkError, centreBlock, requireAuth, signToken, verifyMagic } from '../middleware/auth.js';
import { sendLogged } from '../services/whatsapp.js';
import { bad, normalizePhone, route, text } from '../services/util.js';
import { centreBranding } from '../services/branding.js';

const router = Router();
const MIN_PASSWORD = 8;

function password(v) {
  if (typeof v !== 'string' || v.length < MIN_PASSWORD) throw bad(`Password must be at least ${MIN_PASSWORD} characters`);
  return v;
}
const email = (v) => {
  const e = text(v, 'Email', { max: 200 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('Enter a valid email');
  return e;
};

// Students reach their centre by its code (/s/<code>), not by its id.
async function centreIdByCode(v) {
  const code = String(v ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return null;
  const { rows } = await pool.query('SELECT id FROM centres WHERE code = $1', [code]);
  return rows[0]?.id ?? null;
}

// POST /api/auth/signup — a new centre and its owner account.
// New centres start on a trial (TRIAL_DAYS, TRIAL_STUDENT_LIMIT); the Super
// Admin moves them to a paid plan. PUBLIC_SIGNUP=false turns this off so only
// the Super Admin can create centres.
router.post('/signup', onboardingLimiter, route(async (req, res) => {
  if (process.env.PUBLIC_SIGNUP === 'false') return res.status(403).json({ error: 'Sign-up is closed. Contact Waynur to get your centre set up.' });
  const centreName = text(req.body.centreName, 'Centre name', { max: 120 });
  const city = text(req.body.city, 'City', { max: 80, required: false });
  const name = text(req.body.name, 'Your name', { max: 120 });
  const mail = email(req.body.email);
  const hash = await bcrypt.hash(password(req.body.password), 10);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const taken = await client.query('SELECT 1 FROM users WHERE email = $1', [mail]);
    if (taken.rowCount) throw bad('That email already has an account');
    const c = await client.query(
      `INSERT INTO centres (name, city, plan, valid_until, student_limit, contact_phone)
       VALUES ($1, $2, 'trial', current_date + $3::int, $4, $5) RETURNING id, name, code`,
      [centreName, city, Number(process.env.TRIAL_DAYS) || 14, Number(process.env.TRIAL_STUDENT_LIMIT) || 100, normalizePhone(req.body.phone)]
    );
    const u = await client.query(
      `INSERT INTO users (centre_id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, 'owner') RETURNING id, name, role`,
      [c.rows[0].id, name, mail, hash]
    );
    await client.query('COMMIT');
    const user = u.rows[0];
    res.status(201).json({
      token: signToken({ kind: 'staff', user_id: user.id, centre_id: c.rows[0].id, role: user.role }),
      user: { ...user, centre: await centreBranding(c.rows[0].id) },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// POST /api/auth/login — teachers and owners.
router.post('/login', loginLimiter, route(async (req, res) => {
  const mail = String(req.body.email || '').trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.role, u.password_hash, u.active, u.must_change_password, u.centre_id, c.name AS centre_name, c.code AS centre_code, c.status
       FROM users u JOIN centres c ON c.id = u.centre_id WHERE u.email = $1`,
    [mail]
  );
  const u = rows[0];
  // Same message for unknown email and wrong password.
  if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  if (!u.active || u.status !== 'active') return res.status(403).json({ error: 'This account is not active' });
  res.json({
    token: signToken({ kind: 'staff', user_id: u.id, centre_id: u.centre_id, role: u.role }),
    user: { id: u.id, name: u.name, role: u.role, must_change_password: u.must_change_password, centre: await centreBranding(u.centre_id) },
  });
}));

// POST /api/auth/change-password — { currentPassword, newPassword } (staff).
router.post('/change-password', requireAuth, route(async (req, res) => {
  if (req.user.kind !== 'staff') return res.status(403).json({ error: 'Teacher login required' });
  const u = (await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.user_id])).rows[0];
  if (!u || !(await bcrypt.compare(String(req.body.currentPassword || ''), u.password_hash))) throw bad('Your current password is wrong');
  const next = password(req.body.newPassword);
  if (await bcrypt.compare(next, u.password_hash)) throw bad('Choose a new password, not the one you were given');
  await pool.query('UPDATE users SET password_hash = $1, must_change_password = false WHERE id = $2', [await bcrypt.hash(next, 10), req.user.user_id]);
  res.json({ ok: true });
}));

// POST /api/auth/student-login — { centreId, phone, password }
router.post('/student-login', loginLimiter, route(async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const centreId = await centreIdByCode(req.body.centreCode);
  if (!phone || !centreId) return res.status(401).json({ error: 'Wrong mobile number or password' });
  const { rows } = await pool.query(
    `SELECT s.id, s.name, s.password_hash, s.active, c.id AS centre_id, c.name AS centre_name, c.code AS centre_code, c.status
       FROM students s JOIN centres c ON c.id = s.centre_id WHERE s.centre_id = $1 AND s.phone = $2`,
    [centreId, phone]
  );
  const s = rows[0];
  if (!s || !(await bcrypt.compare(String(req.body.password || ''), s.password_hash))) {
    return res.status(401).json({ error: 'Wrong mobile number or password' });
  }
  if (!s.active || s.status !== 'active') return res.status(403).json({ error: 'This account is not active' });
  res.json({
    token: signToken({ kind: 'student', student_id: s.id, centre_id: s.centre_id }),
    student: { id: s.id, name: s.name, centre: await centreBranding(s.centre_id) },
  });
}));

// ── Login with a WhatsApp code (students) ────────────────────────────────
// POST /api/auth/student-otp { centreId, phone } → a 6-digit code on the
// centre's WhatsApp. Same answer whether or not the number is registered.
const OTP_MINUTES = 10;
const hashCode = (centreId, phone, code) => crypto.createHash('sha256').update(`${centreId}:${phone}:${code}:${process.env.JWT_SECRET}`).digest('hex');

router.post('/student-otp', loginLimiter, route(async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) throw bad('Enter your 10-digit mobile number');
  const centreId = await centreIdByCode(req.body.centreCode);
  const reply = { ok: true, message: 'If this number is registered, a code has been sent on WhatsApp.' };
  if (!centreId) return res.json(reply);
  const s = (await pool.query('SELECT id FROM students WHERE centre_id = $1 AND phone = $2 AND active', [centreId, phone])).rows[0];
  if (!s || await centreBlock(centreId)) return res.json(reply);
  const recent = await pool.query(
    `SELECT count(*)::int AS n FROM login_codes WHERE centre_id = $1 AND phone = $2 AND created_at > now() - interval '15 minutes'`, [centreId, phone]);
  if (recent.rows[0].n >= 3) throw bad('Too many codes asked for. Please wait 15 minutes.');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await pool.query(`INSERT INTO login_codes (centre_id, phone, code_hash, expires_at) VALUES ($1,$2,$3, now() + interval '${OTP_MINUTES} minutes')`,
    [centreId, phone, hashCode(centreId, phone, code)]);
  const sent = await sendLogged({ centreId, phone, kind: 'otp', template: 'otp', params: [code] });
  if (sent.status !== 'sent') throw bad('Could not send the code on WhatsApp. Log in with your password, or ask your teacher.');
  res.json(reply);
}));

// POST /api/auth/student-otp/verify { centreId, phone, code }
router.post('/student-otp/verify', loginLimiter, route(async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const centreId = await centreIdByCode(req.body.centreCode);
  const code = String(req.body.code || '').trim();
  const fail = () => res.status(401).json({ error: 'Wrong or expired code' });
  if (!phone || !centreId || !/^\d{6}$/.test(code)) return fail();
  const row = (await pool.query(
    `SELECT id, code_hash, attempts FROM login_codes WHERE centre_id = $1 AND phone = $2 AND used_at IS NULL AND expires_at > now()
      ORDER BY id DESC LIMIT 1`, [centreId, phone])).rows[0];
  if (!row || row.attempts >= 5) return fail();
  const ok = crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(hashCode(centreId, phone, code)));
  if (!ok) {
    await pool.query('UPDATE login_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
    return fail();
  }
  await pool.query('UPDATE login_codes SET used_at = now() WHERE id = $1', [row.id]);
  const s = (await pool.query(
    `SELECT s.id, s.name, c.id AS centre_id, c.name AS centre_name, c.code AS centre_code FROM students s JOIN centres c ON c.id = s.centre_id
      WHERE s.centre_id = $1 AND s.phone = $2 AND s.active`, [centreId, phone])).rows[0];
  if (!s) return fail();
  res.json({
    token: signToken({ kind: 'student', student_id: s.id, centre_id: s.centre_id }),
    student: { id: s.id, name: s.name, centre: await centreBranding(s.centre_id) },
  });
}));

// POST /api/auth/magic { token } — a WhatsApp link → a student session + where to go.
// Every failure is logged with its exact reason (server log, "[magic]") and
// gets its own message; only a link that is really past its time says "expired".
const NEW_LINK = 'Send any message to your centre on WhatsApp to get a fresh link, or log in with your mobile number.';
const MAGIC_FAIL = {
  expired: (e) => `This link has expired (links work for 3 days${e?.expiredAt ? `; this one ended ${e.expiredAt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}` : ''}). ${NEW_LINK}`,
  bad_signature: () => `This link is not valid for this app. It may have been changed when it was copied. ${NEW_LINK}`,
  malformed: () => `This link is incomplete. Tap it straight from the WhatsApp message instead of copying it. ${NEW_LINK}`,
  not_a_link: () => `This is not a student login link. ${NEW_LINK}`,
  not_found: () => `This link is not valid. It may have been changed when it was copied. ${NEW_LINK}`,
  student_not_found: () => 'We could not find this student at the centre any more. Please ask the centre.',
  student_inactive: () => 'This student account is not active at the centre (marked as left). Please ask the centre.',
};
async function magicFail(res, reason, info = {}, err = null) {
  const ua = String(info.ua || '').slice(0, 120);
  console.warn(`[magic] login link refused: ${reason}${err?.message ? ` (${err.message})` : ''}`
    + `${info.student_id ? ` student=${info.student_id}` : ''}${info.centre_id ? ` centre=${info.centre_id}` : ''}${info.path ? ` path=${info.path}` : ''}`
    + `${err?.issuedAt ? ` issued=${err.issuedAt.toISOString()}` : ''}${err?.expiredAt ? ` expired=${err.expiredAt.toISOString()}` : ''} ua="${ua}"`);
  // The centre's student login page, so the student can still get in with their number.
  const centreCode = Number.isInteger(info.centre_id)
    ? (await pool.query(`SELECT code FROM centres WHERE id = $1 AND status = 'active'`, [info.centre_id])).rows[0]?.code ?? null : null;
  return res.status(reason.startsWith('student') ? 403 : 401).json({ error: MAGIC_FAIL[reason](err), reason, centre_code: reason === 'bad_signature' ? null : centreCode });
}

router.post('/magic', magicLinkLimiter, route(async (req, res) => {
  const ua = req.get('user-agent');
  let p;
  try {
    p = await verifyMagic(req.body.token);
  } catch (err) {
    if (!(err instanceof MagicLinkError)) throw err;
    return magicFail(res, err.reason, { ua, ...(err.payload || {}) }, err);
  }
  const info = { ua, student_id: p.student_id, centre_id: p.centre_id, path: p.path };
  const blocked = await centreBlock(p.centre_id);
  if (blocked) {
    console.warn(`[magic] login link refused: centre_blocked centre=${p.centre_id} student=${p.student_id}`);
    return res.status(403).json({ error: blocked, reason: 'centre_blocked' });
  }
  const s = (await pool.query(
    `SELECT s.id, s.name, s.active, c.id AS centre_id, c.name AS centre_name, c.code AS centre_code FROM students s JOIN centres c ON c.id = s.centre_id
      WHERE s.id = $1 AND s.centre_id = $2`, [p.student_id, p.centre_id])).rows[0];
  if (!s) return magicFail(res, 'student_not_found', info);
  if (!s.active) return magicFail(res, 'student_inactive', info);
  let path = /^\/(test|practice|result)\/\d+$/.test(p.path || '') ? p.path : '/';
  // A link to a test: the student still logs in, but a removed, closed or
  // already-finished test says so instead of failing (and is never "expired").
  let notice = null;
  const m = path.match(/^\/test\/(\d+)$/);
  if (m) {
    const t = (await pool.query(
      `SELECT t.id, t.title, t.status, a.submitted_at FROM tests t
         JOIN batch_students bs ON bs.batch_id = t.batch_id AND bs.student_id = $2 AND (t.section IS NULL OR bs.section = t.section)
         LEFT JOIN attempts a ON a.test_id = t.id AND a.student_id = $2
        WHERE t.id = $1 AND t.centre_id = $3 AND t.mode = 'online'`, [Number(m[1]), s.id, s.centre_id])).rows[0];
    if (!t) { notice = 'That test was removed, or it is not for your batch any more. Here are your open tests.'; path = '/'; }
    else if (t.submitted_at) { notice = `You have already submitted "${t.title}". Here are your answers.`; path = `/result/${t.id}`; }
    else if (t.status !== 'published') { notice = `"${t.title}" is closed now, so it cannot be started. Ask your teacher if you missed it.`; path = '/'; }
    if (notice) console.info(`[magic] link opened for a test that is not open: student=${s.id} test=${m[1]} -> ${path}`);
  }
  res.json({
    token: signToken({ kind: 'student', student_id: s.id, centre_id: s.centre_id }),
    student: { id: s.id, name: s.name, centre: await centreBranding(s.centre_id) },
    path,
    notice,
  });
}));

// GET /api/auth/centre/:code — public: the centre name on the student login page.
router.get('/centre/:code', route(async (req, res) => {
  const { rows } = await pool.query(`SELECT code, name, city FROM centres WHERE code = $1 AND status = 'active'`,
    [String(req.params.code || '').trim().toUpperCase()]);
  if (!rows.length) return res.status(404).json({ error: 'Centre code not found. Ask your teacher for the 6-character centre code.' });
  res.json({ centre: rows[0] });
}));

// GET /api/auth/me — who is logged in, for the profile page and the header
// (institute name and logo are read fresh, so a new logo shows without logging in again).
router.get('/me', requireAuth, route(async (req, res) => {
  if (req.user.kind === 'super_admin') {
    const a = await pool.query('SELECT id, name, email FROM super_admins WHERE id = $1', [req.user.admin_id]);
    return res.json({ kind: 'super_admin', admin: a.rows[0] });
  }
  const centre = await centreBranding(req.user.centre_id);
  if (req.user.kind === 'staff') {
    const u = await pool.query('SELECT id, name, email, phone, role, must_change_password FROM users WHERE id = $1', [req.user.user_id]);
    return res.json({ kind: 'staff', user: u.rows[0], centre });
  }
  const s = await pool.query('SELECT id, name, phone, email, roll_no FROM students WHERE id = $1', [req.user.student_id]);
  res.json({ kind: 'student', student: s.rows[0], centre });
}));

// PATCH /api/auth/profile — the person's own details.
//  Staff: { email, currentPassword } (email is the login, so the password is asked);
//         { name, phone } only for the owner. Others ask the owner: a teacher's
//         number is their WhatsApp for reports and commands.
//  Student: { email } (optional). Name and mobile number are set by the centre:
//           the number is the login and gets the WhatsApp links.
const LOCKED = 'Only the centre owner can change this. Please ask them.';
router.patch('/profile', requireAuth, route(async (req, res) => {
  const b = req.body || {};
  if (req.user.kind === 'student') {
    if (b.name !== undefined || b.phone !== undefined) return res.status(403).json({ error: 'Your name and mobile number are set by your centre. Please ask them to change it.' });
    if (b.email !== undefined) {
      const e = String(b.email || '').trim() ? email(b.email) : null;
      await pool.query('UPDATE students SET email = $1 WHERE id = $2 AND centre_id = $3', [e, req.user.student_id, req.user.centre_id]);
    }
    const s = await pool.query('SELECT id, name, phone, email, roll_no FROM students WHERE id = $1', [req.user.student_id]);
    return res.json({ kind: 'student', student: s.rows[0], centre: await centreBranding(req.user.centre_id) });
  }
  if (req.user.kind !== 'staff') return res.status(403).json({ error: 'Not available for this account' });
  const cur = (await pool.query('SELECT id, name, email, phone, role, password_hash FROM users WHERE id = $1 AND centre_id = $2',
    [req.user.user_id, req.user.centre_id])).rows[0];
  const owner = cur.role === 'owner';
  let { name, phone, email: mail } = cur;
  if (b.name !== undefined) {
    const n = text(b.name, 'Name', { max: 120 });
    if (n !== cur.name && !owner) return res.status(403).json({ error: LOCKED });
    name = n;
  }
  if (b.phone !== undefined) {
    const p = String(b.phone || '').trim() ? normalizePhone(b.phone) : null;
    if (String(b.phone || '').trim() && !p) throw bad('Phone number must be a 10-digit mobile number');
    if (p !== cur.phone && !owner) return res.status(403).json({ error: LOCKED });
    phone = p;
  }
  if (b.email !== undefined) {
    const e = email(b.email);
    if (e !== cur.email) {
      if (!(await bcrypt.compare(String(b.currentPassword || ''), cur.password_hash))) throw bad('Enter your current password to change your login email');
      if ((await pool.query('SELECT 1 FROM users WHERE email = $1 AND id <> $2', [e, cur.id])).rowCount) throw bad('That email already has an account');
      mail = e;
    }
  }
  const { rows } = await pool.query('UPDATE users SET name = $1, phone = $2, email = $3 WHERE id = $4 RETURNING id, name, email, phone, role, must_change_password',
    [name, phone, mail, cur.id]);
  res.json({ kind: 'staff', user: rows[0], centre: await centreBranding(req.user.centre_id) });
}));

export default router;
