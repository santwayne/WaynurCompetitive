// Syllabus, class plans, attendance (panel + register photo on WhatsApp) and
// the monthly progress report that waits for the batch teacher's OK.
// Against a fake Meta Graph API and a fake Claude API.
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/wc_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DB = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = DB;
process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
process.env.NOTIFY_SYNC = '1';
const KEY = 'sk-ant-api03-classes000000000000000000000';
process.env.ANTHROPIC_API_KEY = KEY;
const skip = !DB && 'set TEST_DATABASE_URL to run the API tests';

const PHONE_ID = '1234567890123';
const TOKEN = 'EAAGtesttoken0000xyz';
const sent = [];
const claude = [];
let fake;
let base;
function startFake() {
  return new Promise((resolve) => {
    fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/v1/messages')) {
          const b = JSON.parse(body);
          const content = b.messages[0].content;
          const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
          const data = JSON.parse(blocks.find((x) => x.type === 'text').text);
          let out = {};
          if (blocks.some((x) => x.type === 'image')) {
            claude.push('image');
            out = { absent: data.students.filter((s) => s.roll_no === '2').map((s) => s.id), unsure: data.students.filter((s) => s.roll_no === '3').map((s) => s.id), note: '' };
          } else if (/monthly note/.test(b.system)) {
            claude.push('notes');
            out = { notes: Object.fromEntries(data.students.map((s) => [String(s.student_id), `${s.first_name} works hard; practise ${s.weak_topics[0] || 'revision'}.`])) };
          }
          return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: b.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } }));
        }
        if (req.url === '/files/register.jpg') { res.setHeader('Content-Type', 'image/jpeg'); return res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9])); }
        if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return res.end('{}'); }
        if (req.method === 'GET' && req.url.startsWith('/77700011')) return res.end(JSON.stringify({ url: `${base}/files/register.jpg`, mime_type: 'image/jpeg' }));
        if (req.method === 'GET' && req.url.startsWith(`/${PHONE_ID}`)) return res.end(JSON.stringify({ display_phone_number: '+91 98140 00000', verified_name: 'Sybase' }));
        if (req.method === 'POST' && req.url === `/${PHONE_ID}/messages`) {
          sent.push(JSON.parse(body));
          return res.end(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
        }
        res.statusCode = 404; res.end('{}');
      });
    }).listen(0, () => {
      base = `http://127.0.0.1:${fake.address().port}`;
      process.env.WHATSAPP_API_BASE = base;
      process.env.ANTHROPIC_BASE_URL = base;
      resolve();
    });
  });
}

let request; let app; let pool; let processWebhook; let runMonthlyProgress;
before(async () => {
  if (skip) return;
  await startFake();
  ({ default: request } = await import('supertest'));
  ({ default: pool } = await import('../config/db.js'));
  ({ processWebhook } = await import('../services/waInbound.js'));
  ({ runMonthlyProgress } = await import('../services/approvals.js'));
  const { createApp } = await import('../app.js');
  app = createApp();
  const here = path.dirname(fileURLToPath(import.meta.url));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const schema = fs.readFileSync(path.join(here, '../models/schema.sql'), 'utf8');
  await pool.query(schema);
  await pool.query(schema);
  const bcrypt = (await import('bcryptjs')).default;
  await pool.query(`INSERT INTO super_admins (name, email, password_hash) VALUES ('P', 'admin@waynur.com', $1)`, [await bcrypt.hash('super-secret-pass', 10)]);
});
after(async () => { if (pool) await pool.end(); if (fake) fake.close(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const S = {};
const sentTo = (p) => sent.filter((m) => m.to === `91${p}`);
const absentTo = (p) => sentTo(p).filter((m) => m.template?.name === 'wc_absent_parent');
const lastText = (p) => sentTo(p).filter((m) => m.type === 'text').at(-1)?.text?.body || '';
let wamid = 0;
const wa = (from, msg) => processWebhook({ entry: [{ changes: [{ value: { metadata: { phone_number_id: PHONE_ID }, messages: [{ id: `in.${++wamid}`, from: `91${from}`, ...msg }] } }] }] });
const say = (from, body) => wa(from, { type: 'text', text: { body } });
const ist = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const TEACHER_PHONE = '9800000002';

test('set-up: centre on WhatsApp, owner, a teacher with a number, two batches, students with parents', { skip }, async () => {
  const r = await request(app).post('/api/auth/signup').send({ centreName: 'Sybase', name: 'Rajesh', email: 'o@sy.in', password: 'password123' });
  S.owner = r.body.token;
  const admin = (await request(app).post('/api/admin/login').send({ email: 'admin@waynur.com', password: 'super-secret-pass' })).body.token;
  assert.equal((await request(app).put(`/api/admin/centres/${r.body.user.centre.id}/whatsapp`).set(auth(admin))
    .send({ phoneNumberId: PHONE_ID, accessToken: TOKEN, number: '+91 98140 00000' })).status, 200);
  await request(app).patch('/api/centre/staff/1').set(auth(S.owner)).send({ phone: '9800000001' });
  const t = await request(app).post('/api/centre/staff').set(auth(S.owner)).send({ name: 'Harpreet', email: 't@sy.in', phone: TEACHER_PHONE, password: 'given-pass-1', role: 'teacher' });
  S.teacherId = t.body.user.id;
  const l = await request(app).post('/api/auth/login').send({ email: 't@sy.in', password: 'given-pass-1' });
  await request(app).post('/api/auth/change-password').set(auth(l.body.token)).send({ currentPassword: 'given-pass-1', newPassword: 'teacher-own-pass' });
  S.teacher = (await request(app).post('/api/auth/login').send({ email: 't@sy.in', password: 'teacher-own-pass' })).body.token;
  S.batch = (await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'CDAC 12 PM' })).body.batch.id;
  S.batch2 = (await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'Tally Evening' })).body.batch.id;
  const csv = ['name,phone,roll_no,parent_phone,parent_name', 'Diksha,9882364554,1,9888800001,Mr Devi', 'Amarjit,7067236433,2,9888800002,Mr Singh',
    'Gagan,9317911899,3,9888800003,', 'Himanshu,8580818597,4,,'].join('\n');
  assert.equal((await request(app).post(`/api/centre/batches/${S.batch}/students/import`).set(auth(S.owner)).send({ csv })).status, 200);
  const q = ['subject,topic,question,option_a,option_b,option_c,option_d,answer,explanation,difficulty']
    .concat([1, 2, 3, 4].map((i) => `Computer,Tally Basics,Q${i}?,a,b,c,d,A,x,2`)).join('\n');
  await request(app).post('/api/syllabus/questions/import').set(auth(S.owner)).send({ csv: q });
});

test('batch teachers: owner assigns; teachers cannot', { skip }, async () => {
  assert.equal((await request(app).put(`/api/centre/batches/${S.batch}/teachers`).set(auth(S.teacher)).send({ userIds: [S.teacherId] })).status, 403);
  const r = await request(app).put(`/api/centre/batches/${S.batch}/teachers`).set(auth(S.owner)).send({ userIds: [S.teacherId] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.teachers.map((x) => x.name), ['Harpreet']);
  await request(app).put(`/api/centre/batches/${S.batch2}/teachers`).set(auth(S.owner)).send({ userIds: [S.teacherId] });
  assert.equal((await request(app).get(`/api/centre/batches/${S.batch}`).set(auth(S.teacher))).body.teachers[0].has_whatsapp, true);
});

test('syllabus: owner uploads it; teachers plan classes from it; done classes count as covered', { skip }, async () => {
  const add = 'Computer: Tally Basics\nComputer: GST in Tally\nOffice: MS Word';
  assert.equal((await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.teacher)).send({ add })).status, 403);
  const s = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner)).send({ add });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.deepEqual(s.body.topics.map((t) => t.name), ['Tally Basics', 'GST in Tally', 'MS Word']);
  assert.deepEqual(s.body.coverage, { done: 0, total: 3, pct: 0 });
  S.topics = s.body.topics;
  // Re-order, keep existing ids.
  const re = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner)).send({ topicIds: [S.topics[2].topic_id, S.topics[0].topic_id, S.topics[1].topic_id] });
  assert.deepEqual(re.body.topics.map((t) => t.name), ['MS Word', 'Tally Basics', 'GST in Tally']);

  const p = await request(app).post(`/api/classes/batches/${S.batch}/plans`).set(auth(S.teacher)).send({ classDate: ist(), topicId: S.topics[0].topic_id, notes: 'Ch 1, page 4' });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(p.body.plan.title, 'Tally Basics');
  assert.equal(p.body.plan.teacher, 'Harpreet', 'defaults to the teacher who planned it');
  const mine = await request(app).get('/api/classes/plans/mine').set(auth(S.teacher));
  assert.equal(mine.body.plans.length, 1);
  assert.equal((await request(app).post(`/api/classes/batches/${S.batch}/plans`).set(auth(S.teacher)).send({ classDate: '2026-02-30' })).status, 400);
  const done = await request(app).patch(`/api/classes/plans/${p.body.plan.id}`).set(auth(S.teacher)).send({ status: 'done' });
  assert.equal(done.body.plan.status, 'done');
  const cov = await request(app).get(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.teacher));
  assert.deepEqual(cov.body.coverage, { done: 1, total: 3, pct: 33 });
  assert.equal(cov.body.topics.find((t) => t.name === 'Tally Basics').covered_on, ist());
  await say(TEACHER_PHONE, 'CLASSES');
  assert.match(lastText(TEACHER_PHONE), /CDAC 12 PM, Tally Basics ✓/);
});

test('attendance in the panel: save, then send to parents of absent students (once)', { skip }, async () => {
  const roster = (await request(app).get(`/api/classes/batches/${S.batch}/attendance`).set(auth(S.teacher))).body.students;
  assert.deepEqual(roster.map((s) => s.roll_no), ['1', '2', '3', '4']);
  S.ids = Object.fromEntries(roster.map((s) => [s.roll_no, s.id]));
  const day = '2026-11-20';
  assert.equal((await request(app).put(`/api/classes/batches/${S.batch}/attendance`).set(auth(S.teacher)).send({ date: '2999-01-01', absentIds: [] })).status, 400);
  const r = await request(app).put(`/api/classes/batches/${S.batch}/attendance`).set(auth(S.teacher)).send({ date: day, absentIds: [S.ids['1'], S.ids['4']] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.absent, 2);
  assert.equal(absentTo('9888800001').length, 0, 'saving alone sends nothing');
  const n = await request(app).post(`/api/classes/attendance/${r.body.session_id}/notify`).set(auth(S.teacher));
  assert.equal(n.body.sent.sent, 1);
  assert.equal(n.body.sent.no_number, 1, 'roll 4 has no parent number');
  const m = absentTo('9888800001')[0];
  assert.equal(m.template.name, 'wc_absent_parent');
  assert.deepEqual(m.template.components[0].parameters.map((p) => p.text), ['Sybase', 'Diksha', 'CDAC 12 PM', '20 Nov 2026']);
  await request(app).post(`/api/classes/attendance/${r.body.session_id}/notify`).set(auth(S.teacher));
  assert.equal(absentTo('9888800001').length, 1, 'never twice');
});

test('register photo on WhatsApp: pick batch, Claude reads it, teacher corrects, nothing goes out before OK', { skip }, async () => {
  await wa(TEACHER_PHONE, { type: 'image', image: { id: '77700011', mime_type: 'image/jpeg' } });
  assert.match(lastText(TEACHER_PHONE), /Which batch is it\?[\s\S]*1\. CDAC 12 PM[\s\S]*2\. Tally Evening/);
  await say(TEACHER_PHONE, '1');
  const sum = lastText(TEACHER_PHONE);
  assert.ok(claude.includes('image'), 'Claude was asked to read the photo');
  assert.match(sum, /CDAC 12 PM, .*: 4 students\./);
  assert.match(sum, /Absent \(1\):\n• 2 Amarjit/);
  assert.match(sum, /Could not read, marked present: 3 Gagan/);
  const okId = Number(sum.match(/Reply OK (\d+)/)[1]);
  assert.equal(absentTo('9888800002').length, 0, 'parents wait for OK');

  await say(TEACHER_PHONE, 'ABSENT 2, 3');
  const fixed = lastText(TEACHER_PHONE);
  assert.match(fixed, /Absent \(2\):\n• 2 Amarjit\n• 3 Gagan/);
  assert.match(fixed, new RegExp(`Reply OK ${okId} to message 2 parents`), 'same approval, refreshed list');
  await say(TEACHER_PHONE, 'ABSENT 99');
  assert.match(lastText(TEACHER_PHONE), /Could not find roll number 99/);

  const att = (await request(app).get(`/api/classes/batches/${S.batch}/attendance`).set(auth(S.teacher))).body;
  assert.deepEqual(att.absent.sort(), [S.ids['2'], S.ids['3']].sort());
  assert.equal(att.recent[0].approval, 'pending');

  await say(TEACHER_PHONE, 'OK');
  assert.match(lastText(TEACHER_PHONE), /Sent to 2 parents\./);
  assert.equal(sentTo('9888800002').at(-1).template.name, 'wc_absent_parent');
  assert.equal(absentTo('9888800003').length, 1);
  await say(TEACHER_PHONE, 'OK');
  assert.match(lastText(TEACHER_PHONE), /Nothing is waiting/);
});

test('monthly progress report: made automatically, teacher gets it first, parents only after OK', { skip }, async () => {
  // A test this month with answers, so the report has scores and topics.
  const topic = (await request(app).get('/api/syllabus/topics').set(auth(S.owner))).body.topics.find((t) => t.name === 'Tally Basics');
  const t = await request(app).post('/api/tests').set(auth(S.teacher)).send({ batchId: S.batch, title: 'Tally ticket', kind: 'exit_ticket', mode: 'paper', picks: [{ topicId: topic.id, count: 4 }] });
  await request(app).post(`/api/tests/${t.body.test.id}/paper`).set(auth(S.teacher)).send({ notify: false, results: [
    { studentId: S.ids['1'], answers: [0, 0, 0, 0] }, { studentId: S.ids['2'], answers: [1, 1, 0, null] }] });

  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const before = sent.length;
  const r = await runMonthlyProgress(next);
  assert.equal(r.month, month);
  const mine = r.batches.find((b) => b.batch_id === S.batch);
  assert.ok(mine.approval_id, JSON.stringify(r));
  assert.equal(r.batches.find((b) => b.batch_id === S.batch2).skipped, 'no students');
  const toTeacher = sent.slice(before).filter((m) => m.to === `91${TEACHER_PHONE}`);
  assert.equal(toTeacher.length, 1);
  assert.equal(toTeacher[0].template.name, 'wc_teacher_approval_v2');
  assert.match(toTeacher[0].template.components[0].parameters[2].text, new RegExp(`/batch/${S.batch}/progress\\?month=${month}`));
  assert.ok(!sent.slice(before).some((m) => m.template?.name === 'wc_progress_report'), 'no parent message yet');
  assert.ok(claude.includes('notes'), 'Claude wrote the notes');

  // Running again (the server checks every 30 minutes) changes nothing.
  const again = await runMonthlyProgress(next);
  assert.equal(again.batches.find((b) => b.batch_id === S.batch).already, true);
  assert.equal(sent.slice(before).filter((m) => m.to === `91${TEACHER_PHONE}`).length, 1);

  const panel = await request(app).get(`/api/classes/batches/${S.batch}/progress?month=${month}`).set(auth(S.teacher));
  assert.equal(panel.status, 200, JSON.stringify(panel.body));
  assert.equal(panel.body.approval.status, 'pending');
  const diksha = panel.body.approval.payload.reports.find((x) => x.name === 'Diksha');
  assert.match(diksha.remark, /^Diksha works hard/);
  assert.match(diksha.tests, /1 test, average 100%/);
  const amarjit = panel.body.students.find((s) => s.name === 'Amarjit');
  assert.equal(amarjit.test_avg_pct, 25);
  assert.deepEqual(amarjit.weak, ['Tally Basics']);

  // Only the batch teacher or the owner can approve.
  const other = await request(app).post('/api/centre/staff').set(auth(S.owner)).send({ name: 'Other', email: 'x@sy.in', phone: '9800000009', password: 'given-pass-1', role: 'teacher' });
  assert.equal(other.status, 201);
  await say('9800000009', `OK ${mine.approval_id}`);
  assert.match(lastText('9800000009'), /Only the batch teacher or the owner/);

  await say(TEACHER_PHONE, `OK ${mine.approval_id}`);
  assert.match(lastText(TEACHER_PHONE), /Sent to 3 parents\. 1 without a parent number\./);
  const rep = sentTo('9888800001').find((m) => m.template?.name === 'wc_progress_report');
  const params = rep.template.components[0].parameters.map((p) => p.text);
  assert.equal(params[1], 'Diksha');
  assert.match(params[3], /classes \(\d+%\)|no classes recorded/);
  assert.match(params[5], /^Diksha works hard/);
  const done = await request(app).get(`/api/classes/batches/${S.batch}/progress?month=${month}`).set(auth(S.owner));
  assert.equal(done.body.approval.status, 'approved');
  assert.equal(done.body.approval.decided_by, 'Harpreet');
});

test('NO stops a report; nothing reaches parents', { skip }, async () => {
  const now = new Date();
  const b3 = (await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'Steno' })).body.batch.id;
  await request(app).post('/api/centre/students').set(auth(S.owner)).send({ name: 'Kiran', phone: '9876500077', parent_phone: '9888800077', batchId: b3 });
  await request(app).put(`/api/classes/batches/${b3}/attendance`).set(auth(S.owner)).send({ date: ist(), absentIds: [] });
  const r = await runMonthlyProgress(new Date(now.getFullYear(), now.getMonth() + 1, 1));
  const id = r.batches.find((b) => b.batch_id === b3).approval_id;
  assert.ok(id, 'no teacher assigned → the owner is asked');
  assert.equal(sentTo('9800000001').at(-1).template.name, 'wc_teacher_approval_v2');
  await say('9800000001', `NO ${id}`);
  assert.match(lastText('9800000001'), /Stopped/);
  assert.ok(!sentTo('9888800077').some((m) => m.template?.name === 'wc_progress_report'));
});
