import pool from '../config/db.js';
import { bad } from './util.js';

// The progress report: attendance, tests and weak topics for one student or
// a whole batch over a period (usually one calendar month).

const WEAK_BELOW = Number(process.env.LOOP_STUDENT_WEAK_BELOW) || 50;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-11" → { month, from: "2026-11-01", to: "2026-11-30", label: "November 2026" }. No month = this month. */
export function monthRange(month) {
  const now = new Date();
  const m = month ? String(month).trim() : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const r = m.match(/^(\d{4})-(\d{2})$/);
  if (!r || Number(r[2]) < 1 || Number(r[2]) > 12) throw bad('Month must look like 2026-11');
  const y = Number(r[1]);
  const mo = Number(r[2]);
  const last = new Date(y, mo, 0).getDate();
  return { month: m, from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}`, label: `${MONTHS[mo - 1]} ${y}` };
}

const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);

/** One student. batch = limit to that batch's classes and tests (or null = everything). */
export async function studentProgress(centreId, studentId, { batch = null, from, to }) {
  const batchId = batch?.id ?? null;
  const student = (await pool.query(
    'SELECT id, name, roll_no, phone, parent_name, parent_phone FROM students WHERE id = $1 AND centre_id = $2', [studentId, centreId])).rows[0];
  const att = (await pool.query(
    `SELECT count(*) FILTER (WHERE x.present)::int AS present, count(*)::int AS total,
            array_agg(to_char(a.class_date, 'YYYY-MM-DD') ORDER BY a.class_date) FILTER (WHERE NOT x.present) AS absent_on
       FROM attendance x JOIN attendance_sessions a ON a.id = x.session_id
      WHERE x.student_id = $1 AND a.centre_id = $2 AND ($3::int IS NULL OR a.batch_id = $3) AND a.class_date BETWEEN $4 AND $5`,
    [studentId, centreId, batchId, from, to])).rows[0];
  const { rows: tests } = await pool.query(
    `SELECT t.id, t.title, to_char(a.submitted_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS date, a.score,
            round((SELECT count(*) FROM test_questions q WHERE q.test_id = t.id) * t.marks_correct, 2) AS max
       FROM attempts a JOIN tests t ON t.id = a.test_id
      WHERE a.student_id = $1 AND t.centre_id = $2 AND ($3::int IS NULL OR t.batch_id = $3) AND a.submitted_at IS NOT NULL
        AND (a.submitted_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $4 AND $5
      ORDER BY a.submitted_at`, [studentId, centreId, batchId, from, to]);
  const { rows: topics } = await pool.query(
    `SELECT tp.subject, tp.name, count(*)::int AS answered, count(*) FILTER (WHERE r.is_correct)::int AS correct
       FROM responses r JOIN attempts a ON a.id = r.attempt_id JOIN tests t ON t.id = a.test_id
       JOIN questions q ON q.id = r.question_id JOIN topics tp ON tp.id = q.topic_id
      WHERE a.student_id = $1 AND t.centre_id = $2 AND ($3::int IS NULL OR t.batch_id = $3) AND a.submitted_at IS NOT NULL
        AND (a.submitted_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $4 AND $5
      GROUP BY tp.id ORDER BY (count(*) FILTER (WHERE r.is_correct))::float / count(*), tp.name`, [studentId, centreId, batchId, from, to]);
  const testRows = tests.map((t) => ({ ...t, score: Number(t.score), max: Number(t.max), pct: pct(Number(t.score), Number(t.max)) }));
  const scored = testRows.filter((t) => t.max > 0);
  const topicRows = topics.map((t) => ({ ...t, accuracy: pct(t.correct, t.answered) }));
  return {
    student,
    attendance: { present: att.present, total: att.total, pct: pct(att.present, att.total), absent_on: att.absent_on || [] },
    tests: testRows,
    test_avg_pct: scored.length ? Math.round((10 * scored.reduce((s, t) => s + t.pct, 0)) / scored.length) / 10 : null,
    topics: topicRows,
    weak: topicRows.filter((t) => t.accuracy !== null && t.accuracy < WEAK_BELOW).map((t) => t.name),
  };
}

/** Every active student of a batch, in roll order, plus the batch averages. */
export async function batchProgress(batch, { from, to }) {
  const { rows: roster } = await pool.query(
    `SELECT s.id, bs.section FROM batch_students bs JOIN students s ON s.id = bs.student_id
      WHERE bs.batch_id = $1 AND s.active
      ORDER BY NULLIF(regexp_replace(coalesce(s.roll_no, ''), '\\D', '', 'g'), '')::bigint NULLS LAST, s.roll_no, s.name`, [batch.id]);
  const students = [];
  for (const r of roster) {
    const p = await studentProgress(batch.centre_id, r.id, { batch, from, to });
    students.push({
      id: r.id, name: p.student.name, roll_no: p.student.roll_no, section: r.section, has_parent: Boolean(p.student.parent_phone),
      attendance: p.attendance, tests: p.tests.length, test_avg_pct: p.test_avg_pct, weak: p.weak,
    });
  }
  const withAtt = students.filter((s) => s.attendance.total);
  const withTests = students.filter((s) => s.test_avg_pct !== null);
  return {
    students,
    averages: {
      attendance_pct: withAtt.length ? Math.round((10 * withAtt.reduce((a, s) => a + s.attendance.pct, 0)) / withAtt.length) / 10 : null,
      test_pct: withTests.length ? Math.round((10 * withTests.reduce((a, s) => a + s.test_avg_pct, 0)) / withTests.length) / 10 : null,
      parents: students.filter((s) => s.has_parent).length,
    },
  };
}

/** The two short lines a parent reads on WhatsApp. */
export function parentLines(p) {
  const a = p.attendance.total ? `${p.attendance.present} of ${p.attendance.total} classes (${Math.round(p.attendance.pct)}%)` : 'no classes recorded';
  const t = p.tests.length ? `${p.tests.length} test${p.tests.length > 1 ? 's' : ''}, average ${Math.round(p.test_avg_pct)}%` : 'no tests taken';
  return { attendance: a, tests: t, weak: p.weak.length ? p.weak.slice(0, 5).join(', ') : 'none, keep it up' };
}
