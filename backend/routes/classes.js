import { Router } from 'express';
import pool from '../config/db.js';
import { requireAuth, requireLead, requireStaff } from '../middleware/auth.js';
import { isTeacher, ownBatch, ownStudent } from './centre.js';
import { ensureTopic } from './syllabus.js';
import { bad, intId, notFound, route, text } from '../services/util.js';
import { readRegister, roster, saveAttendance, todayIST } from '../services/attendance.js';
import { notifyAbsent } from '../services/notify.js';
import { batchProgress, studentProgress, monthRange } from '../services/progress.js';
import { approve, cancel, pendingFor } from '../services/approvals.js';
import { draftClassPlan } from '../services/classPlanner.js';
import { parseSyllabusText, syllabusLines } from '../services/syllabusText.js';
import { askFileJSON } from '../services/aiText.js';
import { takeQuota } from '../services/aiLoop.js';
import { SAMPLE_SYLLABUS, sampleSyllabusText } from '../data/sampleSyllabus.js';

export const PLAN_STATUSES = ['planned', 'in_progress', 'done', 'cancelled'];

// What happens in class: the batch's syllabus, the date-wise class plan,
// attendance (typed, or read from a photo of the paper register), and the
// progress report. Every query is scoped by the centre in the token.
const router = Router();
router.use(requireAuth, requireStaff);

const isoDate = (v, what = 'Date') => {
  const s = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw bad(`${what} must be a date like 2026-12-01`);
  return s;
};
function sectionOf(batch, v) {
  if (v === undefined || v === null || !String(v).trim()) return null;
  const sec = (batch.sections || []).find((x) => x.toLowerCase() === String(v).trim().toLowerCase());
  if (!sec) throw bad(`Batch "${batch.name}" has no section "${String(v).trim()}"`);
  return sec;
}
async function ownTopic(centreId, id) {
  const t = await pool.query('SELECT id, subject, name FROM topics WHERE id = $1 AND centre_id = $2', [intId(id, 'topic'), centreId]);
  if (!t.rowCount) throw bad('Unknown topic');
  return t.rows[0];
}
async function ownStaff(centreId, id) {
  const u = await pool.query('SELECT id FROM users WHERE id = $1 AND centre_id = $2 AND active', [intId(id, 'teacher'), centreId]);
  if (!u.rowCount) throw bad('Pick a teacher from your team');
  return u.rows[0].id;
}

// ── Syllabus ─────────────────────────────────────────────────────────────
async function syllabusOf(batchId) {
  const { rows } = await pool.query(
    `SELECT t.id AS topic_id, t.subject, t.name, t.notes AS description, bs.position,
            (SELECT to_char(max(p.class_date), 'YYYY-MM-DD') FROM class_plans p WHERE p.batch_id = bs.batch_id AND p.topic_id = t.id AND p.status = 'done') AS covered_on,
            (SELECT to_char(min(p.class_date), 'YYYY-MM-DD') FROM class_plans p WHERE p.batch_id = bs.batch_id AND p.topic_id = t.id AND p.status = 'planned') AS planned_on
       FROM batch_syllabus bs JOIN topics t ON t.id = bs.topic_id
      WHERE bs.batch_id = $1 ORDER BY bs.position, t.subject, t.name`, [batchId]);
  const done = rows.filter((r) => r.covered_on).length;
  return { topics: rows, coverage: { done, total: rows.length, pct: rows.length ? Math.round((100 * done) / rows.length) : null } };
}

// GET /api/classes/sample-syllabus — a ready SSC CGL / CHSL syllabus to try Syllabus & classes with.
router.get('/sample-syllabus', route(async (req, res) => {
  res.json({ name: SAMPLE_SYLLABUS.name, text: sampleSyllabusText() });
}));

router.get('/batches/:id/syllabus', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  res.json(await syllabusOf(batch.id));
}));

// PUT /api/classes/batches/:id/syllabus
//   { topicIds: [..in teaching order..],
//     add?: [{ subject, name, description? }] | "Subject: Topic — what it covers\n…",
//     descriptions?: { "<topicId>": "what it covers" | "" } }
// Replaces the batch's list. New topics in `add` go into the centre's topic list too (same de-duplication as imports).
// A description is the topic's content, saved as its notes ("" clears it).
// Owner / academic head only; teachers plan their classes from it.
router.put('/batches/:id/syllabus', requireLead, route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const ids = Array.isArray(req.body.topicIds) ? req.body.topicIds.map((x) => intId(x, 'topic')) : [];
  let add = req.body.add ?? [];
  if (typeof add === 'string') add = parseSyllabusText(add);
  if (!Array.isArray(add)) throw bad('add must be a list');
  if (ids.length + add.length > 500) throw bad('Up to 500 topics per batch syllabus');
  const descs = req.body.descriptions && typeof req.body.descriptions === 'object' ? req.body.descriptions : {};
  const descOf = (v) => (v == null ? null : text(String(v), 'Description', { max: 2000, required: false }) || null);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const all = [...ids];
    const setNotes = new Map();
    for (const t of add) {
      const id = await ensureTopic(client, req.user.centre_id, t.subject, t.name);
      all.push(id);
      // A topic the centre already has keeps its description: topics are shared by every batch,
      // so a second syllabus file only fills in a description that is still empty.
      if (t.description && String(t.description).trim()) {
        const cur = (await client.query('SELECT notes FROM topics WHERE id = $1', [id])).rows[0]?.notes;
        if (!cur || !String(cur).trim()) setNotes.set(id, descOf(t.description));
      }
    }
    for (const [k, v] of Object.entries(descs)) setNotes.set(intId(k, 'topic'), descOf(v));
    const order = [...new Set(all)];
    const check = [...new Set([...order, ...setNotes.keys()])];
    if (check.length) {
      const ok = await client.query('SELECT count(*)::int AS n FROM topics WHERE centre_id = $1 AND id = ANY($2::int[])', [req.user.centre_id, check]);
      if (ok.rows[0].n !== check.length) throw bad('Every topic must be one of your centre\'s topics');
    }
    for (const [id, notes] of setNotes) {
      await client.query('UPDATE topics SET notes = $1 WHERE id = $2 AND centre_id = $3', [notes, id, req.user.centre_id]);
    }
    await client.query('DELETE FROM batch_syllabus WHERE batch_id = $1', [batch.id]);
    for (const [i, tid] of order.entries()) {
      await client.query('INSERT INTO batch_syllabus (batch_id, topic_id, position) VALUES ($1,$2,$3)', [batch.id, tid, i + 1]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  res.json(await syllabusOf(batch.id));
}));

// POST /api/classes/syllabus/read-file — { fileName, text } or { fileName, mediaType, data: base64 }
// Reads an uploaded syllabus (PDF, photo, .txt or .csv) into "Subject: Topic — what it covers"
// lines for the syllabus box. Nothing is saved: the owner checks the lines, then presses Save.
// A text file already in that format is read without AI; a PDF, a photo or free-form
// text is read by Claude (AI plan).
const SYLLABUS_FILE_RULES = 'You read a syllabus for an Indian coaching centre (SSC, Railway, Banking, State exams, school boards). '
  + 'List every topic in the order the file teaches them, grouped under its subject. For each topic give: subject (short, e.g. "Quantitative Aptitude"), '
  + 'name (the topic, max 80 characters) and description (what it covers: its sub-topics or content as in the file, max 250 characters, or empty). '
  + 'Use only what is in the file; never add topics. Skip exam dates, marks tables, fees and instructions. '
  + 'Return {"topics": [{"subject": "", "name": "", "description": ""}], "note": "<one short line about anything unclear, or empty>"}.';
const FILE_TYPES = { 'application/pdf': 'document', 'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image' };

router.post('/syllabus/read-file', requireLead, route(async (req, res) => {
  const b = req.body || {};
  const fileName = String(b.fileName || '').slice(0, 200);
  let topics = null;
  let note = '';
  let ai = false;
  if (typeof b.text === 'string') {
    const raw = b.text.slice(0, 200000);
    if (!raw.trim()) throw bad('The file is empty');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    const parsed = parseSyllabusText(raw, { strict: false });
    if (parsed.length && parsed.length >= lines.length * 0.8) topics = parsed;
    else {
      if (!(await takeQuota(req.user.centre_id, 'syllabus_file'))) {
        if (parsed.length) { topics = parsed; note = `${lines.length - parsed.length} line(s) were not in "Subject: Topic" form and were left out.`; }
        else throw bad('This file is not in "Subject: Topic" lines, and reading free-form files needs the AI plan. Write one topic per line as "Subject: Topic — what it covers".');
      } else {
        const out = await askFileJSON({ system: SYLLABUS_FILE_RULES, payload: { file_name: fileName },
          file: { type: 'text', text: raw.slice(0, 60000) }, maxTokens: 4000, timeout: 55000 });
        if (!out) throw bad('Could not read this file. Try again, or paste the topics as "Subject: Topic" lines.');
        topics = out.topics; note = out.note; ai = true;
      }
    }
  } else {
    const kind = FILE_TYPES[b.mediaType];
    if (!kind) throw bad('Upload a PDF, a photo (JPG / PNG), a .txt or a .csv file. For Word files, save as PDF first.');
    const data = String(b.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) throw bad('Attach the syllabus file');
    if (data.length > 7_000_000) throw bad('The file is too large (max about 5 MB). Upload only the syllabus pages.');
    if (!(await takeQuota(req.user.centre_id, 'syllabus_file'))) {
      throw bad('Reading a PDF or photo needs the AI plan (or today\'s AI limit is used up). Paste the topics as "Subject: Topic" lines instead.');
    }
    const out = await askFileJSON({ system: SYLLABUS_FILE_RULES, payload: { file_name: fileName }, maxTokens: 4000, timeout: 55000,
      file: { type: kind, source: { type: 'base64', media_type: b.mediaType, data } } });
    if (!out) throw bad('Could not read this file. Try a clearer photo or a PDF with selectable text, or paste the topics.');
    topics = out.topics; note = out.note; ai = true;
  }
  const clean = (Array.isArray(topics) ? topics : []).map((t) => ({
    subject: String(t?.subject || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    name: String(t?.name || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    description: String(t?.description || '').replace(/\s+/g, ' ').trim().slice(0, 2000) || null,
  })).filter((t) => t.subject && t.name).slice(0, 500);
  if (!clean.length) throw bad('No topics were found in this file.');
  res.json({ topics: clean, text: syllabusLines(clean), ai, note: typeof note === 'string' ? note.slice(0, 300) : '' });
}));

// ── Class plans ──────────────────────────────────────────────────────────
const PLAN_SELECT = `
  SELECT p.id, p.batch_id, b.name AS batch, p.section, to_char(p.class_date, 'YYYY-MM-DD') AS class_date, p.topic_id,
         t.subject, t.name AS topic, p.title, p.notes, p.teacher_id, u.name AS teacher, p.status
    FROM class_plans p JOIN batches b ON b.id = p.batch_id
    LEFT JOIN topics t ON t.id = p.topic_id LEFT JOIN users u ON u.id = p.teacher_id`;

router.get('/batches/:id/plans', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const { rows } = await pool.query(`${PLAN_SELECT} WHERE p.batch_id = $1 ORDER BY p.class_date, p.id`, [batch.id]);
  res.json({ plans: rows });
}));

// The signed-in teacher's schedule: classes in their batches (ticked under
// Batch teachers) that are theirs or have no teacher yet, from a week ago
// (?from=) to 30 days ahead (?to=), plus each batch's syllabus coverage.
router.get('/plans/mine', route(async (req, res) => {
  const today = todayIST();
  const from = req.query.from ? isoDate(req.query.from) : (await pool.query('SELECT ($1::date - 7)::text AS d', [today])).rows[0].d;
  const to = req.query.to ? isoDate(req.query.to) : (await pool.query('SELECT ($1::date + 30)::text AS d', [today])).rows[0].d;
  const teacher = isTeacher(req.user);
  const { rows } = await pool.query(
    `${PLAN_SELECT} WHERE p.centre_id = $1 AND p.class_date BETWEEN $3::date AND $4::date
        AND ${teacher
    ? '(p.teacher_id = $2 OR p.teacher_id IS NULL) AND EXISTS (SELECT 1 FROM batch_teachers bt WHERE bt.batch_id = p.batch_id AND bt.user_id = $2)'
    : 'p.teacher_id = $2'}
      ORDER BY p.class_date, b.name, p.id`, [req.user.centre_id, req.user.user_id, from, to]);
  const batchIds = [...new Set(rows.map((r) => r.batch_id))];
  const coverage = {};
  for (const id of batchIds) coverage[id] = (await syllabusOf(id)).coverage;
  res.json({ from, to, today, plans: rows, coverage });
}));

async function planFields(req, batch, b, cur = null) {
  const f = {};
  if (!cur || b.classDate !== undefined) f.class_date = isoDate(b.classDate, 'Class date');
  if (!cur || b.section !== undefined) f.section = sectionOf(batch, b.section);
  if (!cur || b.topicId !== undefined) f.topic_id = b.topicId ? (await ownTopic(req.user.centre_id, b.topicId)).id : null;
  if (!cur || b.teacherId !== undefined) f.teacher_id = b.teacherId ? await ownStaff(req.user.centre_id, b.teacherId) : (cur ? null : req.user.user_id);
  if (!cur || b.notes !== undefined) f.notes = text(b.notes ?? '', 'Notes', { max: 2000, required: false });
  if (!cur || b.title !== undefined || b.topicId !== undefined) {
    let title = text(b.title ?? '', 'What is taught', { max: 200, required: false });
    if (!title && (f.topic_id ?? cur?.topic_id)) title = (await ownTopic(req.user.centre_id, f.topic_id ?? cur.topic_id)).name;
    if (!title && !cur) throw bad('Pick a topic or write what is taught');
    if (title) f.title = title;
  }
  if (b.status !== undefined) {
    if (b.status === 'completed') b.status = 'done';
    if (!PLAN_STATUSES.includes(b.status)) throw bad('Status must be planned, in_progress, done (completed) or cancelled');
    f.status = b.status;
  }
  return f;
}

router.post('/batches/:id/plans', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const f = await planFields(req, batch, req.body);
  const { rows } = await pool.query(
    `INSERT INTO class_plans (centre_id, batch_id, section, class_date, topic_id, title, notes, teacher_id, status, done_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $9 = 'done' THEN now() END, $10) RETURNING id`,
    [req.user.centre_id, batch.id, f.section, f.class_date, f.topic_id, f.title, f.notes, f.teacher_id, f.status || 'planned', req.user.user_id]);
  res.status(201).json({ plan: (await pool.query(`${PLAN_SELECT} WHERE p.id = $1`, [rows[0].id])).rows[0] });
}));

// POST /api/classes/batches/:id/plans/generate — { startDate?, weekdays?: [1..6], perDay?: 1, section?, teacherId?, includePlanned?, skipDates?: ['2026-12-25'] }
// Days in skipDates (holidays) get no class; classes already planned on a day count towards perDay.
// A draft class plan from the batch syllabus (Claude when available). Nothing
// is saved: the page shows it as an editable table and saves it with /plans/bulk.
router.post('/batches/:id/plans/generate', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const b = req.body || {};
  const start = b.startDate ? isoDate(b.startDate, 'Start date') : todayIST();
  const weekdays = Array.isArray(b.weekdays) ? [...new Set(b.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))] : [1, 2, 3, 4, 5, 6];
  if (!weekdays.length) throw bad('Pick at least one teaching day');
  const perDay = Math.min(6, Math.max(1, Math.round(Number(b.perDay) || 1)));
  const section = sectionOf(batch, b.section);
  const syl = await syllabusOf(batch.id);
  if (!syl.topics.length) throw bad('Upload the syllabus first');
  const todo = syl.topics.filter((t) => !t.covered_on && (b.includePlanned || !t.planned_on));
  if (!todo.length) throw bad('Every syllabus topic is already covered or planned. Tick "include planned topics" to plan them again.');
  const skipDates = (Array.isArray(b.skipDates) ? b.skipDates : String(b.skipDates || '').split(/[\s,;]+/))
    .filter(Boolean).slice(0, 100).map((d) => isoDate(d, 'Holiday date'));
  // Classes this batch (or section) already has on a day count towards "classes a day".
  const { rows: busy } = await pool.query(
    `SELECT to_char(class_date, 'YYYY-MM-DD') AS d, count(*)::int AS n FROM class_plans
      WHERE batch_id = $1 AND class_date >= $2 AND status <> 'cancelled'
        AND (section IS NULL OR $3::text IS NULL OR section = $3)
      GROUP BY class_date`, [batch.id, start, section]);
  const taken = Object.fromEntries(busy.map((r) => [r.d, r.n]));
  const draft = await draftClassPlan(req.user.centre_id, { batchName: batch.name, topics: todo, start, weekdays, perDay, skipDates, taken });
  const teacherId = b.teacherId ? await ownStaff(req.user.centre_id, b.teacherId) : (isTeacher(req.user) ? req.user.user_id : null);
  res.json({ ...draft, section, teacher_id: teacherId, skipped: syl.topics.length - todo.length });
}));

// POST /api/classes/batches/:id/plans/bulk — { plans: [{ classDate, topicId?, title?, notes?, section?, teacherId?, status? }] }
// Saves the edited table in one go (all or nothing; a bad row names its row number).
router.post('/batches/:id/plans/bulk', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const list = Array.isArray(req.body.plans) ? req.body.plans : [];
  if (!list.length) throw bad('The plan has no classes');
  if (list.length > 400) throw bad('Up to 400 classes at a time');
  const rows = [];
  for (const [i, p] of list.entries()) {
    try { rows.push(await planFields(req, batch, p)); } catch (err) { throw bad(`Row ${i + 1}: ${err.message}`); }
  }
  const client = await pool.connect();
  const ids = [];
  try {
    await client.query('BEGIN');
    for (const f of rows) {
      const r = await client.query(
        `INSERT INTO class_plans (centre_id, batch_id, section, class_date, topic_id, title, notes, teacher_id, status, done_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $9 = 'done' THEN now() END, $10) RETURNING id`,
        [req.user.centre_id, batch.id, f.section, f.class_date, f.topic_id, f.title, f.notes, f.teacher_id, f.status || 'planned', req.user.user_id]);
      ids.push(r.rows[0].id);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const { rows: plans } = await pool.query(`${PLAN_SELECT} WHERE p.id = ANY($1::int[]) ORDER BY p.class_date, p.id`, [ids]);
  res.status(201).json({ created: plans.length, plans, coverage: (await syllabusOf(batch.id)).coverage });
}));

async function ownPlan(centreId, id) {
  const p = (await pool.query('SELECT * FROM class_plans WHERE id = $1 AND centre_id = $2', [intId(id, 'class'), centreId])).rows[0];
  if (!p) throw notFound('Class not found');
  return p;
}

// PATCH /api/classes/plans/:id — any of { classDate, section, topicId, title, notes, teacherId, status }
router.patch('/plans/:id', route(async (req, res) => {
  const cur = await ownPlan(req.user.centre_id, req.params.id);
  const batch = await ownBatch(req.user.centre_id, cur.batch_id, req.user);
  const f = await planFields(req, batch, req.body, cur);
  const keys = Object.keys(f);
  if (!keys.length) throw bad('Nothing to change');
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  if (f.status) sets.push(`done_at = CASE WHEN $${keys.indexOf('status') + 2} = 'done' THEN COALESCE(done_at, now()) ELSE NULL END`);
  await pool.query(`UPDATE class_plans SET ${sets.join(', ')} WHERE id = $1`, [cur.id, ...keys.map((k) => f[k])]);
  res.json({ plan: (await pool.query(`${PLAN_SELECT} WHERE p.id = $1`, [cur.id])).rows[0], coverage: (await syllabusOf(batch.id)).coverage });
}));

router.delete('/plans/:id', route(async (req, res) => {
  const cur = await ownPlan(req.user.centre_id, req.params.id);
  await ownBatch(req.user.centre_id, cur.batch_id, req.user);
  await pool.query('DELETE FROM class_plans WHERE id = $1', [cur.id]);
  res.json({ ok: true });
}));

// ── Attendance ───────────────────────────────────────────────────────────
// GET /api/classes/batches/:id/attendance?date=2026-12-01&section=Morning
router.get('/batches/:id/attendance', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const date = req.query.date ? isoDate(req.query.date) : todayIST();
  const section = sectionOf(batch, req.query.section);
  const students = await roster(batch.id, section);
  const session = (await pool.query(
    `SELECT id, source, sent_at, to_char(class_date, 'YYYY-MM-DD') AS class_date FROM attendance_sessions
      WHERE batch_id = $1 AND COALESCE(section, '') = COALESCE($2, '') AND class_date = $3`, [batch.id, section, date])).rows[0] || null;
  const marks = session ? (await pool.query('SELECT student_id, present FROM attendance WHERE session_id = $1', [session.id])).rows : [];
  const { rows: recent } = await pool.query(
    `SELECT a.id, to_char(a.class_date, 'YYYY-MM-DD') AS class_date, a.section, a.source, a.sent_at,
            count(*) FILTER (WHERE x.present)::int AS present, count(*) FILTER (WHERE NOT x.present)::int AS absent,
            (SELECT p.status FROM approvals p WHERE p.session_id = a.id ORDER BY p.id DESC LIMIT 1) AS approval
       FROM attendance_sessions a LEFT JOIN attendance x ON x.session_id = a.id
      WHERE a.batch_id = $1 GROUP BY a.id ORDER BY a.class_date DESC, a.id DESC LIMIT 30`, [batch.id]);
  res.json({ date, section, students, session, absent: marks.filter((m) => !m.present).map((m) => m.student_id), recent });
}));

// POST /api/classes/batches/:id/attendance/read-photo — { image: base64, mediaType, section?, date? }
// Claude reads the paper register and suggests who is absent. Nothing is
// saved: the teacher checks the ticks, then saves. The photo is not stored.
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
router.post('/batches/:id/attendance/read-photo', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const section = sectionOf(batch, req.body.section);
  const mediaType = IMAGE_TYPES.includes(req.body.mediaType) ? req.body.mediaType : 'image/jpeg';
  const image = String(req.body.image || '').replace(/^data:image\/[a-z]+;base64,/, '');
  if (!image || !/^[A-Za-z0-9+/=\s]+$/.test(image)) throw bad('Attach a photo of the register');
  if (image.length > 7_000_000) throw bad('Photo is too large. Take it again a little further away.');
  const date = req.body.date ? isoDate(req.body.date) : todayIST();
  res.json(await readRegister(req.user.centre_id, await roster(batch.id, section), image, mediaType, date));
}));

// PUT /api/classes/batches/:id/attendance — { date, section?, absentIds: [..], source?, notify? }
// Everyone else on the roster is saved as present. notify: true = the person
// saving has checked the list, so the parents of absent students are messaged
// now (once per student per day).
router.put('/batches/:id/attendance', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const r = await saveAttendance({
    centreId: req.user.centre_id, batch, section: sectionOf(batch, req.body.section), date: isoDate(req.body.date),
    absentIds: (Array.isArray(req.body.absentIds) ? req.body.absentIds : []).map((x) => intId(x, 'student')),
    source: req.body.source === 'photo' ? 'photo' : 'manual', userId: req.user.user_id,
  });
  let sent = null;
  if (req.body.notify) {
    sent = await notifyAbsent(r.sessionId);
    await pool.query('UPDATE attendance_sessions SET sent_at = now() WHERE id = $1', [r.sessionId]);
    await pool.query(`UPDATE approvals SET status = 'approved', decided_by = $2, decided_at = now() WHERE session_id = $1 AND status = 'pending'`, [r.sessionId, req.user.user_id]);
  }
  res.json({ session_id: r.sessionId, present: r.present, absent: r.absent, sent });
}));

// POST /api/classes/attendance/:sessionId/notify — message the parents of that day's absent students.
router.post('/attendance/:sessionId/notify', route(async (req, res) => {
  const s = await pool.query('SELECT id, batch_id FROM attendance_sessions WHERE id = $1 AND centre_id = $2', [intId(req.params.sessionId, 'attendance'), req.user.centre_id]);
  if (!s.rowCount) throw notFound('Attendance not found');
  await ownBatch(req.user.centre_id, s.rows[0].batch_id, req.user);
  const sent = await notifyAbsent(s.rows[0].id);
  await pool.query('UPDATE attendance_sessions SET sent_at = now() WHERE id = $1', [s.rows[0].id]);
  await pool.query(`UPDATE approvals SET status = 'approved', decided_by = $2, decided_at = now() WHERE session_id = $1 AND status = 'pending'`, [s.rows[0].id, req.user.user_id]);
  res.json({ sent });
}));

// ── Progress report ──────────────────────────────────────────────────────
// Made automatically on the 1st of every month (server.js) and sent to the
// batch teacher for OK; nobody presses anything. These routes show it.
// GET /api/classes/batches/:id/progress?month=2026-11
router.get('/batches/:id/progress', route(async (req, res) => {
  const batch = await ownBatch(req.user.centre_id, req.params.id, req.user);
  const range = monthRange(req.query.month);
  const approval = (await pool.query(
    `SELECT a.id, a.status, a.payload, a.result, a.created_at, a.decided_at, u.name AS decided_by
       FROM approvals a LEFT JOIN users u ON u.id = a.decided_by
      WHERE a.batch_id = $1 AND a.kind = 'progress' AND a.month = $2 ORDER BY a.id DESC LIMIT 1`, [batch.id, range.month])).rows[0] || null;
  res.json({ ...range, ...(await batchProgress(batch, range)), syllabus: (await syllabusOf(batch.id)).coverage, approval });
}));

// GET /api/classes/students/:id/progress?batchId=3&month=2026-11 (no month = since joining)
router.get('/students/:id/progress', route(async (req, res) => {
  const { id } = await ownStudent(req.user, req.params.id);
  const batch = req.query.batchId ? await ownBatch(req.user.centre_id, req.query.batchId, req.user) : null;
  const range = req.query.month ? monthRange(req.query.month) : { from: '2000-01-01', to: todayIST(), label: 'All time' };
  res.json({ ...range, ...(await studentProgress(req.user.centre_id, id, { batch, ...range })) });
}));

// ── Waiting for the teacher's OK ─────────────────────────────────────────
router.get('/approvals', route(async (req, res) => {
  res.json({ approvals: await pendingFor(req.user.centre_id, req.user) });
}));
router.post('/approvals/:id/approve', route(async (req, res) => {
  res.json(await approve(req.user.centre_id, intId(req.params.id, 'approval'), req.user));
}));
router.post('/approvals/:id/cancel', route(async (req, res) => {
  res.json(await cancel(req.user.centre_id, intId(req.params.id, 'approval'), req.user));
}));

export default router;
