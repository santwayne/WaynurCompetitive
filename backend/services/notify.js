import pool from '../config/db.js';
import { createMagicLink } from '../middleware/auth.js';
import { sendLogged } from './whatsapp.js';
import { isVagueTitle } from './util.js';

// WhatsApp-first, like Waynur: students, parents and teachers get what
// they need on WhatsApp, and every link opens the app already logged in.
// Each function returns counts, and each message is sent at most once per
// person (whatsapp_messages unique index), so it is safe to press again.

const STUDENT_WEAK_BELOW = Number(process.env.LOOP_STUDENT_WEAK_BELOW) || 50;
const appUrl = () => (process.env.APP_URL || 'https://competitive.waynur.com').replace(/\/+$/, '');

/** A short login link (…/go/ + 20 characters) for one student, stored in magic_links. */
export async function studentLink(student, centreId, path) {
  return `${appUrl()}/go/${await createMagicLink({ student_id: student.id, centre_id: centreId, path })}`;
}

function tally(results) {
  const out = { sent: 0, failed: 0, skipped: 0, already: 0, no_number: 0 };
  for (const r of results) {
    if (r === 'no_number') out.no_number += 1;
    else if (r.status === 'duplicate') out.already += 1;
    else out[r.status] = (out[r.status] || 0) + 1;
  }
  return out;
}

const KIND_NAME = { exit_ticket: 'Exit ticket', scheduled: 'Test', retest: 'Re-test' };
const shortDay = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/**
 * The test's name for WhatsApp. Older tests named "today" / "test" get a
 * name from their topics and date instead, e.g. "Percentages, Time & Work test, 1 Dec".
 */
export async function testName(test) {
  if (!isVagueTitle(test.title)) return test.title;
  const { rows } = await pool.query(
    `SELECT t.name FROM test_questions tq JOIN questions q ON q.id = tq.question_id JOIN topics t ON t.id = q.topic_id
      WHERE tq.test_id = $1 GROUP BY t.name ORDER BY min(tq.position) LIMIT 3`, [test.id]);
  const topics = rows.map((r) => r.name).join(', ');
  const kind = KIND_NAME[test.kind] || 'Test';
  return `${topics ? `${topics} ${kind.toLowerCase()}` : kind}, ${shortDay(test.created_at || Date.now())}`;
}

async function centreName(centreId) {
  return (await pool.query('SELECT name FROM centres WHERE id = $1', [centreId])).rows[0]?.name || 'your centre';
}

/** A published online test → every active student in the batch. */
export async function notifyTestOpen(test) {
  if (test.mode !== 'online') return tally([]);
  const name = await centreName(test.centre_id);
  const title = await testName(test);
  const { rows } = await pool.query(
    `SELECT s.id, s.name, s.phone FROM batch_students bs JOIN students s ON s.id = bs.student_id
      WHERE bs.batch_id = $1 AND s.active AND ($2::text IS NULL OR bs.section = $2) ORDER BY s.id`, [test.batch_id, test.section ?? null]);
  const results = [];
  for (const s of rows) {
    results.push(await sendLogged({
      centreId: test.centre_id, phone: s.phone, kind: 'test_open', refType: 'test', refId: test.id,
      template: 'test_open', params: [s.name, title, name, await studentLink(s, test.centre_id, `/test/${test.id}`)],
    }));
  }
  return tally(results);
}

/** Practice sets from the next-class plan → each weak student. */
export async function notifyPractice(test) {
  const name = await centreName(test.centre_id);
  const { rows } = await pool.query(
    `SELECT p.id AS set_id, s.id, s.name, s.phone, t.name AS topic
       FROM practice_sets p JOIN interventions i ON i.id = p.intervention_id
       JOIN students s ON s.id = p.student_id JOIN topics t ON t.id = i.topic_id
      WHERE i.test_id = $1 AND p.completed_at IS NULL AND s.active ORDER BY p.id`, [test.id]);
  const results = [];
  for (const r of rows) {
    results.push(await sendLogged({
      centreId: test.centre_id, phone: r.phone, kind: 'practice', refType: 'practice_set', refId: r.set_id,
      template: 'practice', params: [r.name, name, r.topic, await studentLink(r, test.centre_id, `/practice/${r.set_id}`)],
    }));
  }
  return tally(results);
}

/** Each submitted attempt → the student's parent (if a parent number is saved). */
export async function notifyParents(test, studentIds = null) {
  const name = await centreName(test.centre_id);
  const title = await testName(test);
  const { rows: atts } = await pool.query(
    `SELECT a.id, a.score, s.id AS student_id, s.name, s.parent_phone
       FROM attempts a JOIN students s ON s.id = a.student_id
      WHERE a.test_id = $1 AND a.submitted_at IS NOT NULL AND ($2::int[] IS NULL OR a.student_id = ANY($2::int[]))
      ORDER BY a.id`, [test.id, studentIds]);
  const qCount = (await pool.query('SELECT count(*)::int AS n FROM test_questions WHERE test_id = $1', [test.id])).rows[0].n;
  const max = Math.round(qCount * Number(test.marks_correct) * 100) / 100;
  const results = [];
  for (const a of atts) {
    if (!a.parent_phone) { results.push('no_number'); continue; }
    const { rows: topics } = await pool.query(
      `SELECT t.name, round(100.0 * count(*) FILTER (WHERE r.is_correct) / count(*), 1) AS acc
         FROM responses r JOIN questions q ON q.id = r.question_id JOIN topics t ON t.id = q.topic_id
        WHERE r.attempt_id = $1 GROUP BY t.name ORDER BY acc`, [a.id]);
    const weak = topics.filter((t) => Number(t.acc) < STUDENT_WEAK_BELOW).map((t) => t.name);
    results.push(await sendLogged({
      centreId: test.centre_id, phone: a.parent_phone, kind: 'result_parent', refType: 'attempt', refId: a.id,
      template: 'result_parent',
      params: [name, a.name, `${Number(a.score)} / ${max}`, title, weak.length ? weak.join(', ') : 'none, well done'],
    }));
  }
  return tally(results);
}

/**
 * Onboarding confirmation → the parent, when a student is added with a parent
 * number or the parent number is added/changed later. Sent once per parent
 * number per student (whatsapp_messages unique index), so re-importing a CSV
 * never messages a parent twice.
 */
export async function notifyParentWelcome(centreId, studentId, batchName = null) {
  const { rows } = await pool.query(
    'SELECT id, name, parent_name, parent_phone, active FROM students WHERE id = $1 AND centre_id = $2', [studentId, centreId]);
  const s = rows[0];
  if (!s?.parent_phone || !s.active) return tally(['no_number']);
  let where = batchName;
  if (!where) {
    const b = await pool.query(
      `SELECT b.name FROM batch_students bs JOIN batches b ON b.id = bs.batch_id WHERE bs.student_id = $1 AND b.active ORDER BY b.id LIMIT 1`, [s.id]);
    where = b.rows[0]?.name || 'the coaching';
  }
  return tally([await sendLogged({
    centreId, phone: s.parent_phone, kind: 'parent_welcome', refType: 'student', refId: s.id,
    template: 'parent_welcome', params: [s.parent_name || 'Parent', s.name, await centreName(centreId), where],
  })]);
}

/** The next-class plan → the teacher who made the test. */
export async function notifyTeacher(test) {
  const { rows } = await pool.query('SELECT u.name, u.phone FROM users u WHERE u.id = $1 AND u.active', [test.created_by]);
  const teacher = rows[0];
  if (!teacher?.phone) return tally(['no_number']);
  const name = await centreName(test.centre_id);
  const sub = (await pool.query(
    `SELECT (SELECT count(*)::int FROM attempts WHERE test_id = $1 AND submitted_at IS NOT NULL) AS done,
            (SELECT count(*)::int FROM batch_students bs JOIN students s ON s.id = bs.student_id
              WHERE bs.batch_id = $2 AND s.active AND ($3::text IS NULL OR bs.section = $3)) AS total`, [test.id, test.batch_id, test.section ?? null])).rows[0];
  const { rows: re } = await pool.query(
    `SELECT t.name, i.accuracy FROM interventions i JOIN topics t ON t.id = i.topic_id
      WHERE i.test_id = $1 AND i.kind = 'reteach' ORDER BY i.accuracy NULLS LAST`, [test.id]);
  const reteach = re.length ? re.map((r) => `${r.name} (${Math.round(Number(r.accuracy))}%)`).join(', ') : 'nothing, the batch did well';
  return tally([await sendLogged({
    centreId: test.centre_id, phone: teacher.phone, kind: 'teacher_report', refType: 'test', refId: test.id,
    template: 'teacher_report', params: [name, await testName(test), `${sub.done} of ${sub.total}`, reteach, test.id],
  })]);
}

// Fire-and-forget: WhatsApp must never slow down or break the action the
// teacher/student just took. NOTIFY_SYNC=1 (tests) waits for it instead.
export async function dispatch(fn, what) {
  const run = Promise.resolve().then(fn).catch((err) => console.error(`[notify] ${what} failed:`, err.message));
  if (process.env.NOTIFY_SYNC === '1') await run;
}

const dayLabel = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Parents of the students marked absent in one attendance register (once per student per day). */
export async function notifyAbsent(sessionId) {
  const { rows } = await pool.query(
    `SELECT a.id AS session_id, a.centre_id, to_char(a.class_date, 'YYYY-MM-DD') AS day, a.section, b.name AS batch,
            s.id, s.name, s.parent_phone
       FROM attendance_sessions a JOIN batches b ON b.id = a.batch_id
       JOIN attendance x ON x.session_id = a.id AND NOT x.present JOIN students s ON s.id = x.student_id
      WHERE a.id = $1 AND s.active ORDER BY s.id`, [sessionId]);
  if (!rows.length) return tally([]);
  const name = await centreName(rows[0].centre_id);
  const results = [];
  for (const r of rows) {
    if (!r.parent_phone) { results.push('no_number'); continue; }
    results.push(await sendLogged({
      centreId: r.centre_id, phone: r.parent_phone, kind: 'absent', refType: `attendance:${r.session_id}`, refId: r.id,
      template: 'absent_parent', params: [name, r.name, r.section ? `${r.batch} (${r.section})` : r.batch, dayLabel(r.day)],
    }));
  }
  return tally(results);
}

export { tally, centreName };
