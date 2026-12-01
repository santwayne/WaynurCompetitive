// Centre feedback (1 Dec 2026): one test per point, through the HTTP API.
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/wc_test npm test
// The database is wiped and migrated at the start.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';

const DB = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = DB;
process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
delete process.env.ANTHROPIC_API_KEY; // the plan without AI is what we test
process.env.NOTIFY_SYNC = '1';
const skip = !DB && 'set TEST_DATABASE_URL to run the API tests';

let request; let app; let pool;
before(async () => {
  if (skip) return;
  ({ default: request } = await import('supertest'));
  ({ default: pool } = await import('../config/db.js'));
  const { createApp } = await import('../app.js');
  app = createApp();
  const here = path.dirname(fileURLToPath(import.meta.url));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const schema = fs.readFileSync(path.join(here, '../models/schema.sql'), 'utf8');
  await pool.query(schema);
  await pool.query(schema); // migrations must be safe to run again
});
after(async () => { if (pool) await pool.end(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const S = {};

async function staffLogin(email, password, newPassword) {
  const r = await request(app).post('/api/auth/login').send({ email, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = await request(app).post('/api/auth/change-password').set(auth(r.body.token)).send({ currentPassword: password, newPassword });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  return (await request(app).post('/api/auth/login').send({ email, password: newPassword })).body.token;
}

test('set-up: two centres, a teacher, a batch with students and questions', { skip }, async () => {
  const a = await request(app).post('/api/auth/signup').send({ centreName: 'Gill Academy', name: 'Owner', email: 'o@gill.in', password: 'password123' });
  assert.equal(a.status, 201);
  S.owner = a.body.token; S.code = a.body.user.centre.code; S.centre = a.body.user.centre.id;
  const b = await request(app).post('/api/auth/signup').send({ centreName: 'Other Centre', name: 'Other', email: 'o@other.in', password: 'password123' });
  S.other = b.body.token;
  for (const [email, name] of [['t1@gill.in', 'Ravi'], ['t2@gill.in', 'Simran']]) {
    const t = await request(app).post('/api/centre/staff').set(auth(S.owner)).send({ name, email, password: 'given-pass-1', role: 'teacher' });
    assert.equal(t.status, 201);
    S[name] = { id: t.body.user.id, token: await staffLogin(email, 'given-pass-1', `${name}-own-pass`) };
  }
  const patterns = (await request(app).get('/api/syllabus/exam-patterns').set(auth(S.owner))).body.patterns;
  S.ntpc = patterns.find((p) => p.code === 'RRB-NTPC-CBT1');
  const batch = await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'NTPC Morning', examPatternId: S.ntpc.id });
  S.batch = batch.body.batch.id;
  S.batch2 = (await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'CGL Evening' })).body.batch.id;
  await request(app).put(`/api/centre/batches/${S.batch}/teachers`).set(auth(S.owner)).send({ userIds: [S.Ravi.id] });
  await request(app).put(`/api/centre/batches/${S.batch2}/teachers`).set(auth(S.owner)).send({ userIds: [S.Simran.id] });
  const imp = await request(app).post(`/api/centre/batches/${S.batch}/students/import`).set(auth(S.owner))
    .send({ csv: 'name,phone,parent_phone\nAman,9876500001,9876511111\nBala,9876500002,' });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  S.aman = (await pool.query(`SELECT id FROM students WHERE phone = '9876500001'`)).rows[0].id;
  const rows = [1, 2, 3, 4, 5, 6].map((i) => `Maths,Percentages,"Q${i}?",a,b,c,d,A,why,2`);
  const q = await request(app).post('/api/syllabus/questions/import').set(auth(S.owner))
    .send({ csv: ['subject,topic,question,option_a,option_b,option_c,option_d,answer,explanation,difficulty', ...rows].join('\n') });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  S.pct = (await request(app).get('/api/syllabus/topics').set(auth(S.owner))).body.topics.find((t) => t.name === 'Percentages').id;
});

// 1 ─────────────────────────────────────────────────────────────────────
test('1. exam patterns: an edit shows at once, nothing is cached, other centres never see it', { skip }, async () => {
  const add = await request(app).post('/api/syllabus/exam-patterns').set(auth(S.owner))
    .send({ code: 'weekly', name: 'Weekly mock', version: '2026', durationMin: 30, marksCorrect: 1, marksWrong: '1/4' });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const list = await request(app).get('/api/syllabus/exam-patterns').set(auth(S.owner));
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.equal(list.headers.etag, undefined, 'no ETag, so no 304 with an old list');
  assert.ok(list.body.patterns.some((p) => p.id === add.body.pattern.id));

  const edit = await request(app).patch(`/api/syllabus/exam-patterns/${add.body.pattern.id}`).set(auth(S.owner)).send({ name: 'Weekly mock (new marking)', marksWrong: '1/3' });
  assert.equal(edit.status, 200);
  const after1 = (await request(app).get('/api/syllabus/exam-patterns').set(auth(S.owner))).body.patterns.find((p) => p.id === add.body.pattern.id);
  assert.equal(after1.name, 'Weekly mock (new marking)');
  assert.equal(Number(after1.marks_wrong), 0.33333333);

  const other = (await request(app).get('/api/syllabus/exam-patterns').set(auth(S.other))).body.patterns;
  assert.ok(!other.some((p) => p.id === add.body.pattern.id), 'scoped to the centre');
  assert.equal((await request(app).patch(`/api/syllabus/exam-patterns/${add.body.pattern.id}`).set(auth(S.other)).send({ name: 'x' })).status, 404);

  assert.equal((await request(app).delete(`/api/syllabus/exam-patterns/${add.body.pattern.id}`).set(auth(S.owner))).status, 200);
  assert.ok(!(await request(app).get('/api/syllabus/exam-patterns').set(auth(S.owner))).body.patterns.some((p) => p.id === add.body.pattern.id));
});

// 2 ─────────────────────────────────────────────────────────────────────
test('2. WhatsApp links: not used up by opening, and each failure has its own reason', { skip }, async () => {
  const { signMagic, readTtl } = await import('../middleware/auth.js');
  assert.equal(readTtl('72', '72h'), '72h', 'a TTL without a unit is hours, not 72 milliseconds');
  assert.equal(readTtl('3d', '72h'), '259200s');
  assert.equal(readTtl('10s', '72h'), '72h', 'too short falls back');

  const t = await request(app).post('/api/tests').set(auth(S.Ravi.token)).send({ batchId: S.batch, title: 'Percentages exit ticket, 1 Dec', kind: 'exit_ticket', picks: [{ topicId: S.pct, count: 3 }] });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  S.test = t.body.test.id;
  await request(app).post(`/api/tests/${S.test}/status`).set(auth(S.Ravi.token)).send({ status: 'published' });
  const token = signMagic({ student_id: S.aman, centre_id: S.centre, path: `/test/${S.test}` });

  // A preview fetch (or a second tap) does not spend the link.
  for (let i = 0; i < 3; i += 1) {
    const m = await request(app).post('/api/auth/magic').set('User-Agent', i ? 'Mozilla/5.0 (iPhone)' : 'WhatsApp/2.23').send({ token });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    assert.equal(m.body.path, `/test/${S.test}`);
    assert.equal(m.body.notice, null);
  }

  const expired = jwt.sign({ kind: 'magic', student_id: S.aman, centre_id: S.centre, path: '/', iat: 1, exp: 2 }, process.env.JWT_SECRET);
  const e = await request(app).post('/api/auth/magic').send({ token: expired });
  assert.equal(e.status, 401);
  assert.equal(e.body.reason, 'expired');
  assert.match(e.body.error, /expired/);
  assert.equal(e.body.centre_code, S.code, 'the page can offer the centre\'s login');

  const forged = jwt.sign({ kind: 'magic', student_id: S.aman, centre_id: S.centre, path: '/' }, 'another-secret-0123456789abcdef012345');
  const f = await request(app).post('/api/auth/magic').send({ token: forged });
  assert.deepEqual([f.status, f.body.reason], [401, 'bad_signature']);
  assert.doesNotMatch(f.body.error, /expired/);

  const cut = await request(app).post('/api/auth/magic').send({ token: token.slice(0, 40) });
  assert.deepEqual([cut.status, cut.body.reason], [401, 'malformed']);
  assert.doesNotMatch(cut.body.error, /expired/);

  const staffToken = jwt.sign({ kind: 'staff', user_id: 1, centre_id: S.centre }, process.env.JWT_SECRET);
  assert.equal((await request(app).post('/api/auth/magic').send({ token: staffToken })).body.reason, 'not_a_link');

  await pool.query('UPDATE students SET active = false WHERE id = $1', [S.aman]);
  const gone = await request(app).post('/api/auth/magic').send({ token });
  assert.deepEqual([gone.status, gone.body.reason], [403, 'student_inactive']);
  await pool.query('UPDATE students SET active = true WHERE id = $1', [S.aman]);

  // A closed test logs the student in and says so; it is not "expired".
  await request(app).post(`/api/tests/${S.test}/status`).set(auth(S.Ravi.token)).send({ status: 'closed' });
  const closed = await request(app).post('/api/auth/magic').send({ token });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.path, '/');
  assert.match(closed.body.notice, /closed/);
  await request(app).post(`/api/tests/${S.test}/status`).set(auth(S.Ravi.token)).send({ status: 'published' });
});

// 3 ─────────────────────────────────────────────────────────────────────
test('3. sample syllabus: SSC CGL / CHSL, four subjects, about 10 topics each, uploads as is', { skip }, async () => {
  const r = await request(app).get('/api/classes/sample-syllabus').set(auth(S.owner));
  assert.equal(r.status, 200);
  const lines = r.body.text.split('\n');
  const subjects = new Map();
  for (const l of lines) {
    const [subject, topic] = l.split(': ');
    assert.ok(subject && topic, `"${l}" is "Subject: Topic"`);
    subjects.set(subject, (subjects.get(subject) || 0) + 1);
  }
  assert.deepEqual([...subjects.keys()].sort(), ['English Comprehension', 'General Awareness', 'General Intelligence & Reasoning', 'Quantitative Aptitude']);
  for (const n of subjects.values()) assert.ok(n >= 8 && n <= 10);
  const up = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner)).send({ add: r.body.text });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.coverage.total, lines.length);
  S.syllabus = up.body.topics;
});

// 4 ─────────────────────────────────────────────────────────────────────
test('4. class plan: made from the syllabus as a date-wise table, edited, then saved', { skip }, async () => {
  const g = await request(app).post(`/api/classes/batches/${S.batch}/plans/generate`).set(auth(S.Ravi.token))
    .send({ startDate: '2026-12-05', weekdays: [1, 2, 3, 4, 5, 6] }); // 5 Dec 2026 is a Saturday
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.ai, false, 'no key in tests: one class per topic');
  assert.equal(g.body.classes.length, S.syllabus.length);
  assert.deepEqual(g.body.classes.slice(0, 3).map((c) => c.class_date), ['2026-12-05', '2026-12-07', '2026-12-08'], 'Sunday skipped');
  assert.deepEqual(Object.keys(g.body.classes[0]).sort(), ['class_date', 'status', 'subject', 'title', 'topic', 'topic_id']);
  assert.equal(g.body.teacher_id, S.Ravi.id);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM class_plans')).rows[0].n, 0, 'nothing saved yet');

  // The teacher edits the table before saving: a new title, a moved date, one row less.
  const rows = g.body.classes.slice(0, 5).map((c) => ({ classDate: c.class_date, topicId: c.topic_id, title: c.title, status: c.status }));
  rows[0].title = 'Number System: divisibility rules';
  rows[1].classDate = '2026-12-06';
  const save = await request(app).post(`/api/classes/batches/${S.batch}/plans/bulk`).set(auth(S.Ravi.token)).send({ plans: rows.slice(0, 4) });
  assert.equal(save.status, 201, JSON.stringify(save.body));
  assert.equal(save.body.created, 4);
  assert.equal(save.body.plans[0].title, 'Number System: divisibility rules');
  assert.ok(save.body.plans.some((p) => p.class_date === '2026-12-06'));
  assert.ok(save.body.plans.every((p) => p.teacher_id === S.Ravi.id));
  S.plans = save.body.plans;

  const bad = await request(app).post(`/api/classes/batches/${S.batch}/plans/bulk`).set(auth(S.Ravi.token)).send({ plans: [rows[0], { classDate: 'soon' }] });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /^Row 2:/);

  // Topics already planned are left out of the next draft.
  const again = await request(app).post(`/api/classes/batches/${S.batch}/plans/generate`).set(auth(S.owner)).send({ startDate: '2026-12-20' });
  assert.equal(again.body.classes.length, S.syllabus.length - 4);
});

// 5 ─────────────────────────────────────────────────────────────────────
test('5. teacher dashboard: schedule, Planned / In progress / Completed, coverage counts completed classes', { skip }, async () => {
  const mine = await request(app).get('/api/classes/plans/mine?from=2026-12-01&to=2026-12-31').set(auth(S.Ravi.token));
  assert.equal(mine.status, 200);
  assert.equal(mine.body.plans.length, 4);
  assert.deepEqual(mine.body.coverage[S.batch], { done: 0, total: S.syllabus.length, pct: 0 });

  const ip = await request(app).patch(`/api/classes/plans/${S.plans[0].id}`).set(auth(S.Ravi.token)).send({ status: 'in_progress' });
  assert.equal(ip.status, 200, JSON.stringify(ip.body));
  assert.equal(ip.body.plan.status, 'in_progress');
  assert.equal(ip.body.coverage.done, 0, 'in progress is not covered yet');
  const done = await request(app).patch(`/api/classes/plans/${S.plans[0].id}`).set(auth(S.Ravi.token)).send({ status: 'completed' });
  assert.equal(done.body.plan.status, 'done');
  assert.equal(done.body.coverage.done, 1);
  const after1 = await request(app).get('/api/classes/plans/mine?from=2026-12-01&to=2026-12-31').set(auth(S.Ravi.token));
  assert.equal(after1.body.coverage[S.batch].done, 1);
  assert.equal((await request(app).patch(`/api/classes/plans/${S.plans[1].id}`).set(auth(S.Ravi.token)).send({ status: 'finished' })).status, 400);
});

// 6 ─────────────────────────────────────────────────────────────────────
test('6. a teacher sees and changes only the batches they are ticked under Batch teachers', { skip }, async () => {
  const sim = S.Simran.token;
  assert.deepEqual((await request(app).get('/api/centre/batches').set(auth(sim))).body.batches.map((b) => b.id), [S.batch2]);
  assert.equal((await request(app).get(`/api/centre/batches/${S.batch}`).set(auth(sim))).status, 404);
  assert.equal((await request(app).get(`/api/classes/batches/${S.batch}/plans`).set(auth(sim))).status, 404);
  assert.equal((await request(app).get(`/api/classes/batches/${S.batch}/syllabus`).set(auth(sim))).status, 404);
  assert.equal((await request(app).patch(`/api/classes/plans/${S.plans[1].id}`).set(auth(sim)).send({ status: 'done' })).status, 404);
  assert.equal((await request(app).delete(`/api/classes/plans/${S.plans[1].id}`).set(auth(sim))).status, 404);
  assert.equal((await request(app).get(`/api/tests/${S.test}`).set(auth(sim))).status, 404);
  assert.equal((await request(app).post('/api/tests').set(auth(sim)).send({ batchId: S.batch, title: 'Percentages quiz', kind: 'exit_ticket', picks: [{ topicId: S.pct, count: 1 }] })).status, 404);
  assert.equal((await request(app).patch(`/api/centre/students/${S.aman}`).set(auth(sim)).send({ name: 'X' })).status, 404);
  assert.equal((await request(app).get(`/api/classes/students/${S.aman}/progress`).set(auth(sim))).status, 404);
  assert.equal((await request(app).get(`/api/classes/batches/${S.batch}/attendance`).set(auth(sim))).status, 404);
  assert.equal((await request(app).get('/api/classes/plans/mine?from=2026-12-01&to=2026-12-31').set(auth(sim))).body.plans.length, 0);
  // The owner still sees everything.
  assert.equal((await request(app).get('/api/centre/batches').set(auth(S.owner))).body.batches.length, 2);
});

// 7, 8, 9 ───────────────────────────────────────────────────────────────
test('8. negative marking: 1/3 is stored in full, 2 right + 4 wrong = 0.67 / 6, and old 0.33 data is fixed', { skip }, async () => {
  const { scoreResponses } = await import('../services/loop.js');
  const { parseMarks } = await import('../services/util.js');
  const six = [true, true, false, false, false, false].map((ok) => ({ chosen_index: 0, is_correct: ok }));
  assert.equal(scoreResponses(six, 1, 1 / 3), 0.67);
  assert.equal(scoreResponses(six, 1, 0.33), 0.68, 'what the old 2-decimal storage gave');
  assert.equal(parseMarks('1/3'), 0.33333333);
  assert.equal(parseMarks('0.33'), 0.33333333, '0.33 typed for a third is read as 1/3');
  assert.equal(parseMarks('0.5'), 0.5);
  assert.ok(Number.isNaN(parseMarks('half')));
  assert.equal(Number(S.ntpc.marks_wrong), 0.33333333, 'the shared RRB pattern now stores 1/3');

  // An old test saved with 0.33: running the migration again fixes its marks and the score.
  const t = await request(app).post('/api/tests').set(auth(S.Ravi.token)).send({ batchId: S.batch, title: 'Percentages six question check', kind: 'exit_ticket', picks: [{ topicId: S.pct, count: 6 }] });
  await request(app).post(`/api/tests/${t.body.test.id}/status`).set(auth(S.Ravi.token)).send({ status: 'published' });
  const login = await request(app).post('/api/auth/student-login').send({ centreCode: S.code, phone: '9876500001', password: '9876500001' });
  const st = login.body.token;
  const start = await request(app).post(`/api/student/tests/${t.body.test.id}/start`).set(auth(st));
  const qs = (await pool.query('SELECT id, correct_index FROM questions WHERE id = ANY($1::int[])', [start.body.questions.map((q) => q.id)])).rows;
  const answers = Object.fromEntries(qs.map((q, i) => [q.id, i < 2 ? q.correct_index : (q.correct_index + 1) % 4]));
  const sub = await request(app).post(`/api/student/tests/${t.body.test.id}/submit`).set(auth(st)).send({ answers });
  assert.equal(sub.body.score, 0.67);
  S.sixTest = t.body.test.id; S.studentToken = st;

  await pool.query('UPDATE tests SET marks_wrong = 0.33 WHERE id = $1', [t.body.test.id]);
  await pool.query(`UPDATE attempts SET score = 0.68 WHERE test_id = $1`, [t.body.test.id]);
  const here = path.dirname(fileURLToPath(import.meta.url));
  await pool.query(fs.readFileSync(path.join(here, '../models/schema.sql'), 'utf8'));
  const fixed = (await pool.query('SELECT t.marks_wrong, a.score FROM tests t JOIN attempts a ON a.test_id = t.id WHERE t.id = $1', [t.body.test.id])).rows[0];
  assert.equal(Number(fixed.marks_wrong), 0.33333333);
  assert.equal(Number(fixed.score), 0.67);
});

test('7. the student\'s Finished card has the name, date, score out of the total and a percentage', { skip }, async () => {
  const list = (await request(app).get('/api/student/tests').set(auth(S.studentToken))).body.tests;
  const done = list.find((x) => x.id === S.sixTest);
  assert.equal(done.title, 'Percentages six question check');
  assert.ok(done.submitted_at);
  assert.equal(Number(done.score), 0.67);
  assert.equal(Number(done.max_score), 6);
  assert.equal(done.questions, 6);
  const r = (await request(app).get(`/api/student/tests/${S.sixTest}/result`).set(auth(S.studentToken))).body;
  assert.equal(r.max_score, 6);
  assert.ok(r.submitted_at);
});

test('9. a test needs a real name, and WhatsApp messages use it (old "today" tests get one from their topics)', { skip }, async () => {
  for (const title of ['today', 'Today', 'test', 'aaj', '12', 'x']) {
    const r = await request(app).post('/api/tests').set(auth(S.Ravi.token)).send({ batchId: S.batch, title, kind: 'exit_ticket', picks: [{ topicId: S.pct, count: 1 }] });
    assert.equal(r.status, 400, title);
    assert.match(r.body.error, /does not say what the test is/);
  }
  const { testName } = await import('../services/notify.js');
  const t = (await pool.query('SELECT * FROM tests WHERE id = $1', [S.sixTest])).rows[0];
  assert.equal(await testName(t), 'Percentages six question check');
  assert.match(await testName({ ...t, title: 'today' }), /^Percentages exit ticket, \d+ \w+$/);

  // The parent's result message carries the name, not "today".
  const msg = (await pool.query(
    `SELECT body FROM whatsapp_messages WHERE kind = 'result_parent' ORDER BY id DESC LIMIT 1`)).rows[0];
  if (msg?.body) assert.match(msg.body, /Percentages six question check/);
});
