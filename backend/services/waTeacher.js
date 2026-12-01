import pool from '../config/db.js';
import { downloadMedia } from './whatsapp.js';
import { readRegister, roster, saveAttendance, todayIST } from './attendance.js';
import { absentApproval, approve, cancel, pendingFor } from './approvals.js';

// The teacher's side of attendance and approvals on WhatsApp:
//   (photo of the register)  → "which batch?" if needed → absent list → OK
//   ABSENT 4,7 / NONE        → correct today's list (roll numbers)
//   OK [n] / NO [n]          → send to parents / stop (absent list, monthly report)
//   CLASSES                  → my classes for the next 7 days
// Nothing reaches a parent until the teacher says OK.

const STATE_MINUTES = 60;
const dayLabel = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

async function getState(userId) {
  const { rows } = await pool.query(
    `SELECT state FROM wa_teacher_state WHERE user_id = $1 AND updated_at > now() - make_interval(mins => $2)`, [userId, STATE_MINUTES]);
  return rows[0]?.state || null;
}
async function setState(userId, state) {
  if (!state) return pool.query('DELETE FROM wa_teacher_state WHERE user_id = $1', [userId]);
  return pool.query(
    `INSERT INTO wa_teacher_state (user_id, state, updated_at) VALUES ($1,$2,now())
     ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`, [userId, JSON.stringify(state)]);
}

/** Batches this person can take attendance for: theirs if assigned, else every active batch (owner / head / unassigned teacher). */
async function myBatches(centreId, user) {
  const { rows: mine } = await pool.query(
    `SELECT b.* FROM batch_teachers bt JOIN batches b ON b.id = bt.batch_id WHERE bt.user_id = $1 AND b.active AND b.centre_id = $2 ORDER BY b.name`,
    [user.id, centreId]);
  if (mine.length && user.role === 'teacher') return mine;
  const { rows } = await pool.query('SELECT * FROM batches WHERE centre_id = $1 AND active ORDER BY name', [centreId]);
  return rows;
}

const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function pickFromCaption(batches, caption) {
  const c = norm(caption);
  if (!c) return { batch: batches.length === 1 ? batches[0] : null, section: null };
  if (/^\d+$/.test(c) && batches[Number(c) - 1]) return { batch: batches[Number(c) - 1], section: null };
  const hits = batches.filter((b) => c.includes(norm(b.name)) || norm(b.name).includes(c));
  const batch = hits.length === 1 ? hits[0] : (batches.length === 1 ? batches[0] : null);
  const section = batch ? (batch.sections || []).find((s) => new RegExp(`(^| )${norm(s)}( |$)`).test(c)) || null : null;
  return { batch, section };
}

function summary(batch, section, date, students, absentIds, unsure, approvalId, note) {
  const byId = new Map(students.map((s) => [s.id, s]));
  const label = (s) => `${s.roll_no ? `${s.roll_no} ` : ''}${s.name}${s.has_parent ? '' : ' (no parent number)'}`;
  const lines = [`${batch.name}${section ? ` (${section})` : ''}, ${dayLabel(date)}: ${students.length} students.`];
  if (absentIds.length) lines.push(`Absent (${absentIds.length}):`, ...absentIds.map((id) => `• ${label(byId.get(id))}`));
  else lines.push('Everyone present.');
  if (unsure?.length) lines.push(`Could not read, marked present: ${unsure.map((id) => label(byId.get(id))).join(', ')}`);
  if (note) lines.push(`Note: ${note}`);
  const withParent = absentIds.filter((id) => byId.get(id)?.has_parent).length;
  if (absentIds.length) lines.push('', `Reply OK ${approvalId} to message ${withParent} parent${withParent === 1 ? '' : 's'}.`);
  lines.push('To change the list reply ABSENT and the roll numbers (e.g. ABSENT 4,7), or NONE if all were present.');
  return lines.join('\n');
}

async function finishRegister(centreId, user, batch, section, date, absentIds, unsure, source, note) {
  const saved = await saveAttendance({ centreId, batch, section, date, absentIds, source, userId: user.id });
  const approvalId = await absentApproval(centreId, batch, saved.sessionId, user.id);
  await setState(user.id, { step: 'review', batch_id: batch.id, section, date, session_id: saved.sessionId, approval_id: approvalId });
  return summary(batch, section, date, saved.students, absentIds, unsure, approvalId, note);
}

async function readAndSave(centre, user, batch, section, mediaId) {
  const date = todayIST();
  const students = await roster(batch.id, section);
  if (!students.length) return `${batch.name} has no students yet. Add them in the panel first.`;
  let photo;
  try {
    photo = await downloadMedia(centre.centre_id, mediaId);
  } catch (err) {
    console.error('[waTeacher] photo download failed:', err.message);
    return 'Could not open the photo. Please send it again.';
  }
  let read;
  try {
    read = await readRegister(centre.centre_id, students, photo.base64, photo.mimeType, date);
  } catch (err) {
    if (!(err.status < 500)) throw err;
    await setState(user.id, { step: 'manual', batch_id: batch.id, section, date });
    return `${err.message}\nReply ABSENT and the roll numbers for ${batch.name} (e.g. ABSENT 4,7), or NONE if all were present.`;
  }
  return finishRegister(centre.centre_id, user, batch, section, date, read.absent, read.unsure, 'photo', read.note);
}

/** A photo from a teacher = a register. */
export async function teacherPhoto(centre, user, mediaId, caption) {
  const batches = await myBatches(centre.centre_id, user);
  if (!batches.length) return 'There are no batches yet. Add one in the panel first.';
  const { batch, section } = pickFromCaption(batches, caption);
  if (!batch) {
    await setState(user.id, { step: 'pick_batch', media_id: mediaId, caption: caption || '' });
    return ['Got the register photo. Which batch is it? Reply with the number:', ...batches.map((b, i) => `${i + 1}. ${b.name}`)].join('\n');
  }
  return readAndSave(centre, user, batch, section, mediaId);
}

function parseRolls(arg, students) {
  const tokens = String(arg || '').split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  const ids = [];
  const unknown = [];
  for (const t of tokens) {
    const lt = t.toLowerCase();
    const digits = t.replace(/\D/g, '');
    const hit = students.find((s) => String(s.roll_no || '').toLowerCase() === lt)
      || (digits && students.filter((s) => String(s.roll_no || '').replace(/\D/g, '').replace(/^0+/, '') === digits.replace(/^0+/, '')).length === 1
        && students.find((s) => String(s.roll_no || '').replace(/\D/g, '').replace(/^0+/, '') === digits.replace(/^0+/, '')))
      || (!digits && students.filter((s) => s.name.toLowerCase().split(/\s+/).includes(lt)).length === 1 && students.find((s) => s.name.toLowerCase().split(/\s+/).includes(lt)));
    if (hit) ids.push(hit.id); else unknown.push(t);
  }
  return { ids: [...new Set(ids)], unknown };
}

/**
 * Teacher text that belongs to these flows. Returns a reply, or null when the
 * text is some other command (TESTS, REPORT …) for waInbound to handle.
 */
export async function teacherText(centre, user, text) {
  const c = centre.centre_id;
  const t = text.trim();
  const [word, ...rest] = t.split(/\s+/);
  const cmd = (word || '').toUpperCase();
  const arg = rest.join(' ');
  const state = await getState(user.id);

  if (state?.step === 'pick_batch' && /^\d+$/.test(t)) {
    const batches = await myBatches(c, user);
    const batch = batches[Number(t) - 1];
    if (!batch) return `Reply a number from 1 to ${batches.length}.`;
    const section = pickFromCaption([batch], state.caption).section;
    return readAndSave(centre, user, batch, section, state.media_id);
  }

  if (cmd === 'ABSENT' || cmd === 'NONE') {
    if (!state || !['review', 'manual'].includes(state.step)) return 'Send a photo of today\'s register first.';
    const batch = (await pool.query('SELECT * FROM batches WHERE id = $1 AND centre_id = $2', [state.batch_id, c])).rows[0];
    if (!batch) return 'That batch is no longer there.';
    const students = await roster(batch.id, state.section);
    let ids = [];
    if (cmd === 'ABSENT') {
      const p = parseRolls(arg, students);
      if (!arg.trim()) return 'Write the roll numbers after ABSENT, e.g. ABSENT 4,7';
      if (p.unknown.length) return `Could not find roll number ${p.unknown.join(', ')} in ${batch.name}. Nothing changed. Try again, e.g. ABSENT 4,7`;
      ids = p.ids;
    }
    return finishRegister(c, user, batch, state.section, state.date, ids, [], state.step === 'review' ? 'photo' : 'manual', null);
  }

  if (cmd === 'OK' || cmd === 'NO') {
    const pending = await pendingFor(c, { id: user.id, role: user.role });
    let id = /^\d+$/.test(arg) ? Number(arg) : null;
    if (!id) {
      if (!pending.length) return 'Nothing is waiting for your OK.';
      if (pending.length > 1) {
        return ['More than one thing is waiting. Reply OK with its number:', ...pending.map((p) => `${p.id}: ${p.kind === 'absent'
          ? `absent list, ${p.batch}, ${dayLabel(p.class_date)}` : `${p.label} progress report, ${p.batch}`}`)].join('\n');
      }
      id = pending[0].id;
    }
    if (cmd === 'NO') {
      await cancel(c, id, { id: user.id, role: user.role });
      return `Stopped. Nothing was sent to parents for number ${id}.`;
    }
    const r = await approve(c, id, { id: user.id, role: user.role });
    await setState(user.id, null);
    const s = r.sent;
    return `Sent to ${s.sent} parent${s.sent === 1 ? '' : 's'}.${s.no_number ? ` ${s.no_number} without a parent number.` : ''}${s.failed ? ` ${s.failed} could not be sent; see the WhatsApp page.` : ''}${s.skipped ? ` ${s.skipped} not sent: WhatsApp is not connected.` : ''}${s.already ? ` ${s.already} already had it.` : ''}`;
  }

  if (cmd === 'CLASSES') {
    const { rows } = await pool.query(
      `SELECT to_char(p.class_date, 'YYYY-MM-DD') AS d, b.name AS batch, p.section, p.title, p.status
         FROM class_plans p JOIN batches b ON b.id = p.batch_id
        WHERE p.centre_id = $1 AND p.teacher_id = $2 AND p.class_date BETWEEN $3::date AND $3::date + 7 AND p.status <> 'cancelled'
        ORDER BY p.class_date, b.name`, [c, user.id, todayIST()]);
    if (!rows.length) return 'No classes planned for you in the next 7 days.';
    return ['Your classes (next 7 days):', ...rows.map((r) => `${dayLabel(r.d)}: ${r.batch}${r.section ? ` (${r.section})` : ''}, ${r.title}${r.status === 'done' ? ' ✓' : ''}`)].join('\n');
  }
  return null;
}

export const TEACHER_EXTRA_HELP = [
  'Send a photo of the register: absent students are read from it, and their parents get a message after you reply OK',
  'ABSENT 4,7: correct today\'s absent list (roll numbers); NONE: all present',
  'OK 15 / NO 15: send to parents, or stop',
  'CLASSES: your classes for the next 7 days',
];
