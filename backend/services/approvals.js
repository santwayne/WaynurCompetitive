import pool from '../config/db.js';
import { bad, notFound } from './util.js';
import { sendLogged } from './whatsapp.js';
import { centreName, notifyAbsent, tally } from './notify.js';
import { batchProgress, monthRange, parentLines, studentProgress } from './progress.js';
import { takeQuota } from './aiLoop.js';
import { askJSON } from './aiText.js';

// Messages to parents that wait for the batch teacher's OK, on WhatsApp
// ("OK 15") or in the panel:
//   absent   → the absent list read from a register photo the teacher sent
//   progress → the monthly progress report, made automatically on the 1st
// Parents get exactly the text the teacher approved (stored in payload).

const appUrl = () => (process.env.APP_URL || 'https://competitive.waynur.com').replace(/\/+$/, '');

/** Staff who may say OK for a batch: its teachers with a WhatsApp number, else the owner(s). */
export async function approversFor(batch) {
  const { rows: teachers } = await pool.query(
    `SELECT u.id, u.name, u.phone FROM batch_teachers bt JOIN users u ON u.id = bt.user_id
      WHERE bt.batch_id = $1 AND u.active ORDER BY u.name`, [batch.id]);
  if (teachers.length) return teachers;
  const { rows: owners } = await pool.query(
    `SELECT id, name, phone FROM users WHERE centre_id = $1 AND role = 'owner' AND active ORDER BY id`, [batch.centre_id]);
  return owners;
}

// ── Monthly progress report ──────────────────────────────────────────────
const REMARK_RULES = 'You are the class teacher at an Indian government-exam coaching centre writing the monthly note for parents. '
  + 'For each student, write ONE warm, specific, honest sentence (max 25 words) from the numbers given: name a strength if there is one, '
  + 'and the topics to practise. Never invent numbers or topics, never compare with other students, plain simple English. '
  + 'Return {"notes": {"<student_id>": "<sentence>"}}.';

function fallbackRemark(p) {
  if (!p.tests.length && !p.attendance.total) return 'No classes or tests were recorded this month.';
  const parts = [];
  if (p.attendance.total && p.attendance.pct < 75) parts.push('Please help improve attendance');
  if (p.weak.length) parts.push(`needs more practice in ${p.weak.slice(0, 3).join(', ')}`);
  if (!parts.length) return p.tests.length ? 'Good, steady work this month. Keep it up.' : 'Attended regularly this month. Keep it up.';
  const s = parts.join('; ');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

/** Builds the report (with AI notes when available) and asks the batch teacher for OK. Safe to call twice. */
export async function createProgressApproval(batch, month) {
  const range = monthRange(month);
  const existing = await pool.query(
    `SELECT id, status FROM approvals WHERE batch_id = $1 AND month = $2 AND kind = 'progress' AND status <> 'cancelled'`, [batch.id, range.month]);
  if (existing.rowCount) return { approval_id: existing.rows[0].id, already: true };

  const summary = await batchProgress(batch, range);
  if (!summary.students.length) return { skipped: 'no students' };
  if (!summary.students.some((s) => s.attendance.total || s.tests)) return { skipped: 'no classes or tests this month' };
  const details = [];
  for (const s of summary.students) details.push(await studentProgress(batch.centre_id, s.id, { batch, from: range.from, to: range.to }));

  // AI notes in chunks of 25 students; anything missing or odd → the plain note.
  const notes = {};
  for (let i = 0; i < details.length; i += 25) {
    const chunk = details.slice(i, i + 25).filter((p) => p.tests.length || p.attendance.total);
    if (!chunk.length || !(await takeQuota(batch.centre_id, 'progress_report'))) continue;
    const out = await askJSON({
      system: REMARK_RULES,
      payload: {
        batch: batch.name,
        month: range.label,
        students: chunk.map((p) => ({
          student_id: p.student.id, first_name: p.student.name.split(/\s+/)[0],
          attendance_pct: p.attendance.pct, classes: p.attendance.total, tests: p.tests.length, average_pct: p.test_avg_pct,
          strong_topics: p.topics.filter((t) => t.accuracy >= 75 && t.answered >= 3).map((t) => t.name).slice(0, 3),
          weak_topics: p.weak.slice(0, 4),
        })),
      },
      maxTokens: 2500,
    });
    if (out?.notes && typeof out.notes === 'object') Object.assign(notes, out.notes);
  }
  const reports = details.map((p) => {
    const l = parentLines(p);
    const n = notes[String(p.student.id)];
    const remark = typeof n === 'string' && n.trim() && n.length <= 300 ? n.trim().replace(/\s+/g, ' ') : fallbackRemark(p);
    return {
      student_id: p.student.id, name: p.student.name, roll_no: p.student.roll_no, parent_phone: p.student.parent_phone,
      attendance: l.attendance, tests: l.tests, remark, ai: remark !== fallbackRemark(p),
    };
  });

  const approvers = await approversFor(batch);
  let ins;
  try {
    ins = await pool.query(
      `INSERT INTO approvals (centre_id, kind, batch_id, month, approver_ids, payload) VALUES ($1,'progress',$2,$3,$4,$5) RETURNING id`,
      [batch.centre_id, batch.id, range.month, approvers.map((a) => a.id), JSON.stringify({ label: range.label, reports, averages: summary.averages })]);
  } catch (err) {
    if (err.code === '23505') return { already: true };
    throw err;
  }
  const id = ins.rows[0].id;
  const name = await centreName(batch.centre_id);
  const avg = summary.averages;
  const line = [
    avg.attendance_pct !== null ? `Average attendance ${Math.round(avg.attendance_pct)}%` : null,
    avg.test_pct !== null ? `average test score ${Math.round(avg.test_pct)}%` : null,
  ].filter(Boolean).join(', ');
  const results = [];
  for (const a of approvers) {
    if (!a.phone) { results.push('no_number'); continue; }
    results.push(await sendLogged({
      centreId: batch.centre_id, phone: a.phone, kind: 'approval', refType: 'approval', refId: id,
      template: 'teacher_approval',
      params: [name, `The ${range.label} progress report for ${batch.name} (${reports.length} students, ${reports.filter((r) => r.parent_phone).length} parents)`,
        `${line ? `${line}. ` : ''}See it: ${appUrl()}/batch/${batch.id}/progress?month=${range.month}`, id],
    }));
  }
  return { approval_id: id, sent_to_teacher: tally(results) };
}

/** Runs on the 1st of the month: last month's report for every active batch of every active centre. */
export async function runMonthlyProgress(now = new Date()) {
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const month = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  const { rows: batches } = await pool.query(
    `SELECT b.* FROM batches b JOIN centres c ON c.id = b.centre_id
      WHERE b.active AND c.status = 'active' AND (c.valid_until IS NULL OR c.valid_until >= current_date) ORDER BY b.id`);
  const out = [];
  for (const b of batches) {
    try { out.push({ batch_id: b.id, ...(await createProgressApproval(b, month)) }); }
    catch (err) { console.error(`[progress] batch ${b.id} failed:`, err.message); out.push({ batch_id: b.id, error: err.message }); }
  }
  return { month, batches: out };
}

// ── Absent list from a register photo (WhatsApp) ─────────────────────────
/** Opens (or refreshes) the approval for one attendance register; the teacher who sent the photo can OK it. */
export async function absentApproval(centreId, batch, sessionId, userId) {
  const cur = await pool.query(`SELECT id FROM approvals WHERE session_id = $1 AND kind = 'absent' AND status = 'pending'`, [sessionId]);
  if (cur.rowCount) return cur.rows[0].id;
  const ids = [...new Set([userId, ...(await approversFor(batch)).map((a) => a.id)])];
  const { rows } = await pool.query(
    `INSERT INTO approvals (centre_id, kind, batch_id, session_id, approver_ids, requested_by) VALUES ($1,'absent',$2,$3,$4,$5) RETURNING id`,
    [centreId, batch.id, sessionId, ids, userId]);
  return rows[0].id;
}

// ── OK / NO ──────────────────────────────────────────────────────────────
async function loadApproval(centreId, id) {
  const a = (await pool.query('SELECT * FROM approvals WHERE id = $1 AND centre_id = $2', [Number(id), centreId])).rows[0];
  if (!a) throw notFound(`No approval number ${id}`);
  return a;
}

async function mayDecide(a, user) {
  if (user.role === 'owner' || user.role === 'academic_head') return true;
  return (a.approver_ids || []).includes(user.id ?? user.user_id);
}

/** Sends what was approved to the parents. user = { id|user_id, role }. */
export async function approve(centreId, id, user) {
  const a = await loadApproval(centreId, id);
  if (!(await mayDecide(a, user))) throw bad('Only the batch teacher or the owner can approve this');
  if (a.status !== 'pending') throw bad(`This was already ${a.status}`);
  const claimed = await pool.query(
    `UPDATE approvals SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1 AND status = 'pending' RETURNING id`,
    [a.id, user.id ?? user.user_id]);
  if (!claimed.rowCount) throw bad('This was already decided');
  let result;
  if (a.kind === 'absent') {
    result = await notifyAbsent(a.session_id);
    await pool.query('UPDATE attendance_sessions SET sent_at = now() WHERE id = $1', [a.session_id]);
  } else {
    const p = a.payload || {};
    const name = await centreName(centreId);
    const out = [];
    for (const r of p.reports || []) {
      const st = (await pool.query('SELECT parent_phone, active FROM students WHERE id = $1', [r.student_id])).rows[0];
      if (!st?.active || !st.parent_phone) { out.push('no_number'); continue; }
      out.push(await sendLogged({
        centreId, phone: st.parent_phone, kind: 'progress', refType: `progress:${a.month}`, refId: r.student_id,
        template: 'progress_report', params: [name, r.name, p.label, r.attendance, r.tests, r.remark],
      }));
    }
    result = tally(out);
  }
  await pool.query('UPDATE approvals SET result = $2 WHERE id = $1', [a.id, JSON.stringify(result)]);
  return { approval: { id: a.id, kind: a.kind, status: 'approved' }, sent: result };
}

export async function cancel(centreId, id, user) {
  const a = await loadApproval(centreId, id);
  if (!(await mayDecide(a, user))) throw bad('Only the batch teacher or the owner can stop this');
  if (a.status !== 'pending') throw bad(`This was already ${a.status}`);
  await pool.query(`UPDATE approvals SET status = 'cancelled', decided_by = $2, decided_at = now() WHERE id = $1`, [a.id, user.id ?? user.user_id]);
  return { approval: { id: a.id, kind: a.kind, status: 'cancelled' } };
}

/** Pending approvals this staff member can decide (newest first). */
export async function pendingFor(centreId, user) {
  const uid = user.id ?? user.user_id;
  const lead = user.role === 'owner' || user.role === 'academic_head';
  const { rows } = await pool.query(
    `SELECT a.id, a.kind, a.batch_id, b.name AS batch, a.month, a.session_id, a.created_at,
            to_char(s.class_date, 'YYYY-MM-DD') AS class_date, a.payload->>'label' AS label
       FROM approvals a JOIN batches b ON b.id = a.batch_id LEFT JOIN attendance_sessions s ON s.id = a.session_id
      WHERE a.centre_id = $1 AND a.status = 'pending' AND ($2 OR $3 = ANY(a.approver_ids))
      ORDER BY a.created_at DESC`, [centreId, lead, uid]);
  return rows;
}
