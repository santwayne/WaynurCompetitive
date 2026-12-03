import pool from '../config/db.js';
import { bad } from './util.js';
import { takeQuota } from './aiLoop.js';
import { askVisionJSON } from './aiText.js';

// Attendance shared by the panel (routes/classes.js) and the teacher's
// WhatsApp (services/waInbound.js): the roster, reading a register photo,
// and saving the day's register.

export const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

/** Active students of a batch (or one section), in roll-number order. */
export async function roster(batchId, section = null) {
  const { rows } = await pool.query(
    `SELECT s.id, s.name, s.roll_no, s.parent_phone IS NOT NULL AS has_parent, bs.section
       FROM batch_students bs JOIN students s ON s.id = bs.student_id
      WHERE bs.batch_id = $1 AND s.active AND ($2::text IS NULL OR bs.section = $2)
      ORDER BY NULLIF(regexp_replace(coalesce(s.roll_no, ''), '\\D', '', 'g'), '')::bigint NULLS LAST, s.roll_no, s.name`, [batchId, section]);
  return rows;
}

const REGISTER_RULES = 'You read a photo of a paper attendance register from an Indian coaching centre. '
  + 'The data lists the students in this batch with their id, roll number and name. '
  + 'Find the column for the date given (or the last filled-in column if no date is written) and decide, for each listed student, '
  + 'whether they are marked absent (A, ab, a cross, a circle, a blank where others have P or a tick) or present (P, a tick, a signature). '
  + 'Match rows by roll number first, then by name (spellings may differ; names may be written in Roman, Gurmukhi or Devanagari). '
  + 'Never guess: a student you cannot find or read goes in "unsure". '
  + 'Return {"absent": [ids], "unsure": [ids], "note": "<one short line about anything unclear, or empty>"}. '
  + 'The note is shown to the teacher: name students by roll number and name only, never by id.';

/**
 * Claude reads the register and suggests who is absent. Returns
 * { absent, unsure, note } (student ids from `students` only), or throws a
 * 400 the teacher can act on. The photo is never stored.
 */
export async function readRegister(centreId, students, image, mediaType, date) {
  if (!students.length) throw bad('No students in this batch yet');
  if (!(await takeQuota(centreId, 'attendance_photo'))) {
    throw bad('Reading the register photo needs the AI plan (or today\'s AI limit is used up). Mark the absent students by hand instead.');
  }
  const out = await askVisionJSON({
    system: REGISTER_RULES, image, mediaType,
    payload: { date, students: students.map((s) => ({ id: s.id, roll_no: s.roll_no, name: s.name })) },
  });
  if (!out) throw bad('Could not read the photo. Take a clear, straight photo in good light, or mark the absent students by hand.');
  const known = new Set(students.map((s) => s.id));
  const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => known.has(n)))];
  const absent = ids(out.absent);
  return { absent, unsure: ids(out.unsure).filter((x) => !absent.includes(x)), note: cleanNote(out.note) };
}

/** Saves one day's register: everyone on the roster is present unless in absentIds. Returns the session id. */
export async function saveAttendance({ centreId, batch, section, date, absentIds, source = 'manual', userId }) {
  if (date > todayIST()) throw bad('Attendance cannot be saved for a future date');
  const students = await roster(batch.id, section);
  if (!students.length) throw bad('No students in this batch yet');
  const known = new Set(students.map((s) => s.id));
  const absent = new Set(absentIds);
  for (const id of absent) if (!known.has(id)) throw bad(`Student ${id} is not in this ${section ? 'section' : 'batch'}`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const s = await client.query(
      `INSERT INTO attendance_sessions (centre_id, batch_id, section, class_date, source, taken_by) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (batch_id, COALESCE(section, ''), class_date) DO UPDATE SET source = EXCLUDED.source, taken_by = EXCLUDED.taken_by
       RETURNING id`, [centreId, batch.id, section, date, source, userId]);
    const sessionId = s.rows[0].id;
    await client.query('DELETE FROM attendance WHERE session_id = $1', [sessionId]);
    for (const st of students) {
      await client.query('INSERT INTO attendance (session_id, student_id, present) VALUES ($1,$2,$3)', [sessionId, st.id, !absent.has(st.id)]);
    }
    await client.query('COMMIT');
    return { sessionId, students, present: students.length - absent.size, absent: absent.size };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** The AI's note for the teacher, without database ids such as "(id 155)" or "id: 155". */
export function cleanNote(note) {
  if (typeof note !== 'string') return '';
  return note.replace(/\s*\(\s*id[:#\s]*\d+\s*\)/gi, '').replace(/\bid[:#\s]*\d+\b,?\s*/gi, '').replace(/\s{2,}/g, ' ').trim().slice(0, 300);
}
