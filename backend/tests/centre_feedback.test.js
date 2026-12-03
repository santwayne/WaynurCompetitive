// Centre feedback (Dec 2026): student passwords, parent welcome on WhatsApp,
// a centre's own exam patterns, sections inside a batch, and the Claude API
// key in the Super Admin panel. Through the HTTP API, against a fake Meta
// Graph API and a fake Claude API.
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
delete process.env.ANTHROPIC_API_KEY;
const skip = !DB && 'set TEST_DATABASE_URL to run the API tests';

// ── Fake Meta Graph API + fake Claude API on one server ──────────────────
const PHONE_ID = '1234567890123';
const TOKEN = 'EAAGtesttoken0000xyz';
const GOOD_KEY = 'sk-ant-api03-good0000000000000000000000';
const sent = [];
const claudeCalls = [];
let fake;
function startFake() {
  return new Promise((resolve) => {
    fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/v1/messages')) {
          const b = JSON.parse(body || '{}');
          claudeCalls.push({ key: req.headers['x-api-key'], model: b.model });
          if (req.headers['x-api-key'] !== GOOD_KEY) {
            res.statusCode = 401;
            return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
          }
          if (b.model === 'no-such-model') {
            res.statusCode = 404;
            return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model not found' } }));
          }
          return res.end(JSON.stringify({
            id: 'msg_1', type: 'message', role: 'assistant', model: b.model, stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 },
          }));
        }
        if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return res.end('{}'); }
        if (req.method === 'GET' && req.url.startsWith(`/${PHONE_ID}`)) {
          return res.end(JSON.stringify({ display_phone_number: '+91 98140 00000', verified_name: 'Sybase', quality_rating: 'GREEN' }));
        }
        if (req.method === 'POST' && req.url === `/${PHONE_ID}/messages`) {
          sent.push(JSON.parse(body));
          return res.end(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
        }
        res.statusCode = 404; res.end('{}');
      });
    }).listen(0, () => {
      const base = `http://127.0.0.1:${fake.address().port}`;
      process.env.WHATSAPP_API_BASE = base;
      process.env.ANTHROPIC_BASE_URL = base;
      resolve();
    });
  });
}

let request; let app; let pool;
before(async () => {
  if (skip) return;
  await startFake();
  ({ default: request } = await import('supertest'));
  ({ default: pool } = await import('../config/db.js'));
  const { createApp } = await import('../app.js');
  app = createApp();
  const here = path.dirname(fileURLToPath(import.meta.url));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const schema = fs.readFileSync(path.join(here, '../models/schema.sql'), 'utf8');
  await pool.query(schema);
  await pool.query(schema); // migrations must be safe to run again
  const bcrypt = (await import('bcryptjs')).default;
  await pool.query(`INSERT INTO super_admins (name, email, password_hash) VALUES ('Pankaj', 'admin@waynur.com', $1)`, [await bcrypt.hash('super-secret-pass', 10)]);
});
after(async () => { if (pool) await pool.end(); if (fake) fake.close(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const S = {};
const sentTo = (phone10) => sent.filter((m) => m.to === `91${phone10}`);
const studentLogin = (phone, password) => request(app).post('/api/auth/student-login').send({ centreCode: S.code, phone, password });

test('set-up: centre with WhatsApp connected, a teacher, questions', { skip }, async () => {
  const r = await request(app).post('/api/auth/signup').send({ centreName: 'Sybase Computer Education', name: 'Rajesh', email: 'o@sy.in', password: 'password123' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  S.owner = r.body.token;
  S.code = r.body.user.centre.code;
  S.centre = r.body.user.centre.id;
  S.admin = (await request(app).post('/api/admin/login').send({ email: 'admin@waynur.com', password: 'super-secret-pass' })).body.token;
  const wa = await request(app).put(`/api/admin/centres/${S.centre}/whatsapp`).set(auth(S.admin))
    .send({ phoneNumberId: PHONE_ID, accessToken: TOKEN, number: '+91 98140 00000' });
  assert.equal(wa.status, 200, JSON.stringify(wa.body));
  const t = await request(app).post('/api/centre/staff').set(auth(S.owner)).send({ name: 'Teacher', email: 't@sy.in', password: 'given-pass-1', role: 'teacher' });
  assert.equal(t.status, 201);
  S.teacherId = t.body.user.id;
  const login = await request(app).post('/api/auth/login').send({ email: 't@sy.in', password: 'given-pass-1' });
  await request(app).post('/api/auth/change-password').set(auth(login.body.token)).send({ currentPassword: 'given-pass-1', newPassword: 'teacher-own-pass' });
  S.teacher = (await request(app).post('/api/auth/login').send({ email: 't@sy.in', password: 'teacher-own-pass' })).body.token;
  const qcsv = ['subject,topic,question,option_a,option_b,option_c,option_d,answer,explanation,difficulty']
    .concat([1, 2, 3, 4, 5, 6].map((i) => `Computer,Tally,Question ${i}?,a${i},b${i},c${i},d${i},A,because,2`)).join('\n');
  assert.equal((await request(app).post('/api/syllabus/questions/import').set(auth(S.owner)).send({ csv: qcsv })).status, 200);
  S.topic = (await request(app).get('/api/syllabus/topics').set(auth(S.owner))).body.topics[0].id;
});

test('exam patterns: the centre makes, edits and deletes its own; shared ones stay read-only', { skip }, async () => {
  const body = { code: 'cdac-mock', name: 'CDAC mock', version: '2026', durationMin: 45, marksCorrect: 1, marksWrong: 0.25,
    sections: [{ subject: 'Tally', questions: 20 }, { subject: 'MS Office', questions: 20 }] };
  assert.equal((await request(app).post('/api/syllabus/exam-patterns').set(auth(S.teacher)).send(body)).status, 403, 'teachers cannot');
  const c = await request(app).post('/api/syllabus/exam-patterns').set(auth(S.owner)).send(body);
  assert.equal(c.status, 201, JSON.stringify(c.body));
  S.pattern = c.body.pattern.id;
  assert.equal(c.body.pattern.code, 'CDAC-MOCK');

  const e = await request(app).patch(`/api/syllabus/exam-patterns/${S.pattern}`).set(auth(S.owner)).send({ marksWrong: 0.5, name: 'CDAC mock test' });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(Number(e.body.pattern.marks_wrong), 0.5);
  assert.equal(e.body.pattern.duration_min, 45, 'fields not sent stay');
  assert.equal(e.body.pattern.sections.length, 2);

  const list = (await request(app).get('/api/syllabus/exam-patterns').set(auth(S.owner))).body.patterns;
  const shared = list.find((p) => p.shared);
  assert.ok(shared && list.some((p) => p.id === S.pattern && !p.shared));
  assert.equal((await request(app).patch(`/api/syllabus/exam-patterns/${shared.id}`).set(auth(S.owner)).send({ marksWrong: 0 })).status, 400);
  assert.equal((await request(app).delete(`/api/syllabus/exam-patterns/${shared.id}`).set(auth(S.owner))).status, 400);

  // Another centre cannot see or change it.
  const other = await request(app).post('/api/auth/signup').send({ centreName: 'Other', name: 'X', email: 'x@ot.in', password: 'password123' });
  S.other = other.body.token;
  assert.equal((await request(app).patch(`/api/syllabus/exam-patterns/${S.pattern}`).set(auth(S.other)).send({ marksWrong: 0 })).status, 404);
  assert.ok(!(await request(app).get('/api/syllabus/exam-patterns').set(auth(S.other))).body.patterns.some((p) => p.id === S.pattern));

  // In use by a batch → cannot be deleted.
  const tmp = await request(app).post('/api/syllabus/exam-patterns').set(auth(S.owner)).send({ ...body, code: 'tmp' });
  assert.equal((await request(app).delete(`/api/syllabus/exam-patterns/${tmp.body.pattern.id}`).set(auth(S.owner))).status, 200);
});

test('sections: a batch has sections; a student sits in one; bad names are refused', { skip }, async () => {
  const b = await request(app).post('/api/centre/batches').set(auth(S.owner))
    .send({ name: 'CDAC 12 PM', examPatternId: S.pattern, sections: ['Morning', 'Evening'] });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  S.batch = b.body.batch.id;
  assert.deepEqual(b.body.batch.sections, ['Morning', 'Evening']);
  // The teacher teaches this batch (only then can they see it, its students and its tests).
  assert.equal((await request(app).put(`/api/centre/batches/${S.batch}/teachers`).set(auth(S.owner)).send({ userIds: [S.teacherId] })).status, 200);
  assert.equal((await request(app).delete(`/api/syllabus/exam-patterns/${S.pattern}`).set(auth(S.owner))).status, 400, 'pattern in use');
  assert.equal((await request(app).patch(`/api/centre/batches/${S.batch}`).set(auth(S.owner)).send({ sections: ['A', 'a'] })).status, 400, 'duplicate');
  assert.equal((await request(app).post('/api/centre/students').set(auth(S.owner))
    .send({ name: 'Nobody', phone: '9876500099', batchId: S.batch, section: 'Night' })).status, 400, 'unknown section');
});

test('add a student: optional password, section, and the parent gets a welcome once', { skip }, async () => {
  const r = await request(app).post('/api/centre/students').set(auth(S.owner)).send({
    name: 'Aditya Chaudhary', phone: '9816574159', parent_phone: '9888800001', parent_name: 'Sunil Kumar',
    password: 'aditya123', batchId: S.batch, section: 'morning',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  S.aditya = r.body.student_id;
  assert.equal(r.body.parent_welcome, true);
  const msgs = sentTo('9888800001');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].template.name, 'wc_parent_welcome');
  const params = msgs[0].template.components[0].parameters.map((p) => p.text);
  assert.deepEqual(params, ['Sunil Kumar', 'Aditya Chaudhary', 'Sybase Computer Education', 'CDAC 12 PM']);

  assert.equal((await studentLogin('9816574159', '9816574159')).status, 401, 'mobile is not the password when one is set');
  assert.equal((await studentLogin('9816574159', 'aditya123')).status, 200);

  // Adding the same student again (same parent) sends nothing new.
  await request(app).post('/api/centre/students').set(auth(S.owner)).send({ name: 'Aditya Chaudhary', phone: '9816574159', parent_phone: '9888800001', batchId: S.batch });
  assert.equal(sentTo('9888800001').length, 1);
  const batch = (await request(app).get(`/api/centre/batches/${S.batch}`).set(auth(S.owner))).body;
  assert.equal(batch.students.find((s) => s.id === S.aditya).section, 'Morning', 'section kept, name matched case-insensitively');

  // Too-short password is refused.
  assert.equal((await request(app).post('/api/centre/students').set(auth(S.owner)).send({ name: 'Short', phone: '9876500098', password: '123' })).status, 400);
});

test('edit a student: the centre sets a new password; a new parent number gets the welcome', { skip }, async () => {
  const e = await request(app).patch(`/api/centre/students/${S.aditya}`).set(auth(S.teacher)).send({ password: 'new-pass-77' });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.password_changed, true);
  assert.equal((await studentLogin('9816574159', 'aditya123')).status, 401);
  assert.equal((await studentLogin('9816574159', 'new-pass-77')).status, 200);
  assert.equal((await request(app).patch(`/api/centre/students/${S.aditya}`).set(auth(S.owner)).send({ password: 'abc' })).status, 400);
  // An empty password field leaves the password alone.
  assert.equal((await request(app).patch(`/api/centre/students/${S.aditya}`).set(auth(S.owner)).send({ password: '', name: 'Aditya C' })).status, 200);
  assert.equal((await studentLogin('9816574159', 'new-pass-77')).status, 200);

  await request(app).patch(`/api/centre/students/${S.aditya}`).set(auth(S.owner)).send({ parent_phone: '9888800002' });
  assert.equal(sentTo('9888800002').length, 1);
  await request(app).patch(`/api/centre/students/${S.aditya}`).set(auth(S.owner)).send({ parent_phone: '9888800002', name: 'Aditya Chaudhary' });
  assert.equal(sentTo('9888800002').length, 1, 'same number again: no second message');
});

test('CSV import: section and password columns; each parent welcomed once', { skip }, async () => {
  const csv = ['name,phone,roll_no,parent_phone,parent_name,section,password',
    'Amarjit,7067236433,CDA12P-09,9888800010,Mr Singh,Evening,',
    'Diksha Devi,9882364554,CDA12P-01,,,Morning,diksha99',
    'Gagandeep,9317911899,CDA12P-03,9888800011,,,'].join('\n');
  const r = await request(app).post(`/api/centre/batches/${S.batch}/students/import`).set(auth(S.owner)).send({ csv });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.parent_welcome, 2);
  assert.equal(sentTo('9888800010').length, 1);
  assert.equal(sentTo('9888800011').length, 1);
  assert.equal((await studentLogin('9882364554', 'diksha99')).status, 200);
  assert.equal((await studentLogin('7067236433', '7067236433')).status, 200, 'no password column → mobile number');
  await request(app).post(`/api/centre/batches/${S.batch}/students/import`).set(auth(S.owner)).send({ csv });
  assert.equal(sentTo('9888800010').length, 1, 're-import: no repeat');
  const bad = ['name,phone,section', 'X,9876500050,Night'].join('\n');
  const br = await request(app).post(`/api/centre/batches/${S.batch}/students/import`).set(auth(S.owner)).send({ csv: bad });
  assert.equal(br.status, 400);
  assert.match(br.body.error, /Row 2.*no section "Night"/);
});

test('a test for one section reaches only that section', { skip }, async () => {
  const students = (await request(app).get(`/api/centre/batches/${S.batch}`).set(auth(S.owner))).body.students;
  const gagan = students.find((s) => s.name === 'Gagandeep');
  assert.equal(gagan.section, null);
  const mv = await request(app).put(`/api/centre/batches/${S.batch}/students/${gagan.id}/section`).set(auth(S.owner)).send({ section: 'Evening' });
  assert.equal(mv.status, 200, JSON.stringify(mv.body));

  const t = await request(app).post('/api/tests').set(auth(S.teacher)).send({
    batchId: S.batch, title: 'Tally exit ticket', kind: 'exit_ticket', picks: [{ topicId: S.topic, count: 3 }], section: 'Evening',
  });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.test.section, 'Evening');
  assert.equal(Number(t.body.test.marks_wrong), 0.5, "the centre's own pattern marking");
  S.test = t.body.test.id;
  assert.equal((await request(app).post('/api/tests').set(auth(S.teacher)).send({
    batchId: S.batch, title: 'X', kind: 'exit_ticket', picks: [{ topicId: S.topic, count: 1 }], section: 'Night',
  })).status, 400);

  const before = sent.length;
  assert.equal((await request(app).post(`/api/tests/${S.test}/status`).set(auth(S.teacher)).send({ status: 'published' })).status, 200);
  const to = sent.slice(before).filter((m) => m.template?.name === 'wc_test_open_v2').map((m) => m.to).sort();
  assert.deepEqual(to, ['917067236433', '919317911899'], 'only the Evening section');

  const evening = (await studentLogin('7067236433', '7067236433')).body.token;
  const morning = (await studentLogin('9882364554', 'diksha99')).body.token;
  assert.ok((await request(app).get('/api/student/tests').set(auth(evening))).body.tests.some((x) => x.id === S.test));
  assert.ok(!(await request(app).get('/api/student/tests').set(auth(morning))).body.tests.some((x) => x.id === S.test));
  assert.equal((await request(app).post(`/api/student/tests/${S.test}/start`).set(auth(morning))).status, 404);

  // The diagnosis counts only the section's students.
  const d = await request(app).get(`/api/tests/${S.test}/diagnosis`).set(auth(S.owner));
  assert.equal(d.status, 200);
  assert.equal(d.body.diagnosis.participation.total, 2);

  // A section with a test cannot be removed; an empty one can.
  assert.equal((await request(app).patch(`/api/centre/batches/${S.batch}`).set(auth(S.owner)).send({ sections: ['Morning'] })).status, 400);
  const keep = await request(app).patch(`/api/centre/batches/${S.batch}`).set(auth(S.owner)).send({ sections: ['Evening'] });
  assert.equal(keep.status, 200, JSON.stringify(keep.body));
  const after2 = (await request(app).get(`/api/centre/batches/${S.batch}`).set(auth(S.owner))).body.students;
  assert.equal(after2.find((s) => s.name === 'Diksha Devi').section, null, 'Morning students now have no section');
});

test('Claude API key: set in the Super Admin panel, stored encrypted, used by the app', { skip }, async () => {
  assert.equal((await request(app).get('/api/admin/settings/ai').set(auth(S.owner))).status, 403, 'centres cannot');
  const st = await request(app).get('/api/admin/settings/ai').set(auth(S.admin));
  assert.equal(st.status, 200);
  assert.equal(st.body.configured, false);

  assert.equal((await request(app).put('/api/admin/settings/ai').set(auth(S.admin)).send({ apiKey: 'hello' })).status, 400, 'format');
  const wrong = await request(app).put('/api/admin/settings/ai').set(auth(S.admin)).send({ apiKey: 'sk-ant-api03-wrong000000000000000000000' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /rejected/);
  const badModel = await request(app).put('/api/admin/settings/ai').set(auth(S.admin)).send({ apiKey: GOOD_KEY, model: 'no-such-model' });
  assert.equal(badModel.status, 400);

  const ok = await request(app).put('/api/admin/settings/ai').set(auth(S.admin)).send({ apiKey: GOOD_KEY, model: 'claude-haiku-5-5' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.configured, true);
  assert.equal(ok.body.source, 'panel');
  assert.equal(ok.body.model, 'claude-haiku-5-5');
  assert.ok(!JSON.stringify(ok.body).includes(GOOD_KEY), 'the key is never sent back');
  const row = (await pool.query("SELECT value_enc FROM platform_settings WHERE key = 'anthropic_api_key'")).rows[0];
  assert.ok(row.value_enc.startsWith('v1:') && !row.value_enc.includes(GOOD_KEY), 'stored encrypted');

  const t = await request(app).post('/api/admin/settings/ai/test').set(auth(S.admin));
  assert.deepEqual(t.body, { ok: true });

  // The app's AI wording now uses the saved key and model.
  const { askJSON } = await import('../services/aiText.js');
  const n = claudeCalls.length;
  await askJSON({ system: 'x', payload: {} });
  assert.equal(claudeCalls.length, n + 1);
  assert.deepEqual(claudeCalls.at(-1), { key: GOOD_KEY, model: 'claude-haiku-5-5' });

  const del = await request(app).delete('/api/admin/settings/ai').set(auth(S.admin));
  assert.equal(del.body.configured, false);
});
