// Centre feedback (2 Dec 2026): short WhatsApp links, "Update plan" refreshing
// and removing items, Super Admin test message as a template, the message log
// showing Meta's approved text, syllabus descriptions and syllabus files.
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
process.env.CREDENTIALS_ENCRYPTION_KEY = 'test-credentials-key-0123456789abcdef';
process.env.APP_URL = 'https://competitive.waynur.com';
process.env.NOTIFY_SYNC = '1';
delete process.env.ANTHROPIC_API_KEY;
const skip = !DB && 'set TEST_DATABASE_URL to run the API tests';

// ── Fake Graph API: wc_connection_test not approved yet; wc_test_open_v2 approved
// with an OLDER text than the code's (ends in "All the best!").
const PHONE_ID = '1234567890123';
const WABA = '555000111222';
const TOKEN = 'EAAGtesttoken0000xyz';
const OLD_TEST_OPEN = 'Hi {{1}}, a new test "{{2}}" is open at {{3}}. Start here: {{4}} All the best!';
const sent = [];
let fake;
function startFake() {
  return new Promise((resolve) => {
    fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'bad token' } })); }
        if (req.method === 'GET' && req.url.startsWith(`/${PHONE_ID}`)) return res.end(JSON.stringify({ display_phone_number: '+91 98140 00000', verified_name: 'Gill' }));
        if (req.method === 'GET' && req.url.startsWith(`/${WABA}/message_templates`)) {
          return res.end(JSON.stringify({ data: [{ name: 'wc_test_open_v2', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: OLD_TEST_OPEN }] }] }));
        }
        if (req.method === 'POST' && req.url === `/${PHONE_ID}/messages`) {
          const b = JSON.parse(body);
          sent.push(b);
          if (b.template?.name === 'wc_connection_test') { res.statusCode = 404; return res.end(JSON.stringify({ error: { code: 132001, message: 'Template name does not exist in the translation' } })); }
          return res.end(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
        }
        res.statusCode = 404; res.end('{}');
      });
    }).listen(0, () => { process.env.WHATSAPP_API_BASE = `http://127.0.0.1:${fake.address().port}`; resolve(); });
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
  await pool.query(schema); // safe to run again
  const bcrypt = (await import('bcryptjs')).default;
  await pool.query(`INSERT INTO super_admins (name, email, password_hash) VALUES ('P', 'admin@waynur.com', $1)`, [await bcrypt.hash('super-secret-pass', 10)]);
});
after(async () => { if (pool) await pool.end(); if (fake) fake.close(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const S = {};

test('set-up: centre, batch, students, Maths + Reasoning questions', { skip }, async () => {
  const a = await request(app).post('/api/auth/signup').send({ centreName: 'Gill Academy', name: 'Owner', email: 'o@gill.in', password: 'password123' });
  assert.equal(a.status, 201);
  S.owner = a.body.token; S.centre = a.body.user.centre.id;
  S.batch = (await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'NTPC Morning' })).body.batch.id;
  const imp = await request(app).post(`/api/centre/batches/${S.batch}/students/import`).set(auth(S.owner))
    .send({ csv: 'name,phone,parent_phone\nAman,9876500001,\nBala,9876500002,\nChetan,9876500003,' });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  S.students = (await pool.query('SELECT id FROM students WHERE centre_id = $1 ORDER BY id', [S.centre])).rows.map((r) => r.id);
  const rows = [];
  for (let i = 1; i <= 8; i += 1) rows.push(`Maths,Percentages,"P${i}?",a,b,c,d,A,why,2`);
  for (let i = 1; i <= 8; i += 1) rows.push(`Reasoning,Series,"S${i}?",a,b,c,d,A,why,2`);
  const q = await request(app).post('/api/syllabus/questions/import').set(auth(S.owner))
    .send({ csv: ['subject,topic,question,option_a,option_b,option_c,option_d,answer,explanation,difficulty', ...rows].join('\n') });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const topics = (await request(app).get('/api/syllabus/topics').set(auth(S.owner))).body.topics;
  S.pct = topics.find((t) => t.name === 'Percentages').id;
  S.series = topics.find((t) => t.name === 'Series').id;
});

test('WhatsApp links are short (20-character token in the database) and still give clear reasons', { skip }, async () => {
  const { studentLink } = await import('../services/notify.js');
  const link = await studentLink({ id: S.students[0] }, S.centre, '/');
  const token = link.split('/go/')[1];
  assert.match(token, /^[A-Za-z0-9_-]{20}$/);
  assert.ok(link.length < 60, `link is ${link.length} characters`);

  for (const ua of ['WhatsApp/2.23', 'Mozilla/5.0 (iPhone)']) {
    const m = await request(app).post('/api/auth/magic').set('User-Agent', ua).send({ token });
    assert.equal(m.status, 200, JSON.stringify(m.body));
  }
  assert.equal((await pool.query('SELECT opened_count FROM magic_links WHERE token = $1', [token])).rows[0].opened_count >= 1, true);

  const cut = await request(app).post('/api/auth/magic').send({ token: token.slice(0, 15) });
  assert.deepEqual([cut.status, cut.body.reason], [401, 'malformed']);
  const unknown = await request(app).post('/api/auth/magic').send({ token: 'A'.repeat(20) });
  assert.deepEqual([unknown.status, unknown.body.reason], [401, 'not_found']);

  await pool.query(`UPDATE magic_links SET expires_at = now() - interval '1 minute' WHERE token = $1`, [token]);
  const old = await request(app).post('/api/auth/magic').send({ token });
  assert.deepEqual([old.status, old.body.reason], [401, 'expired']);

  // Long links sent before the change keep working until they expire.
  const { signMagic } = await import('../middleware/auth.js');
  const legacy = await request(app).post('/api/auth/magic').send({ token: signMagic({ student_id: S.students[0], centre_id: S.centre, path: '/' }) });
  assert.equal(legacy.status, 200);
});

test('Update plan refreshes items and removes ones the test no longer supports (e.g. "Series: Re-teach")', { skip }, async () => {
  const t = await request(app).post('/api/tests').set(auth(S.owner))
    .send({ batchId: S.batch, title: 'wetrwet', kind: 'exit_ticket', picks: [{ topicId: S.pct, count: 2 }, { topicId: S.series, count: 2 }] });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  S.test = t.body.test.id;
  const qs = (await pool.query(
    'SELECT q.id, q.topic_id FROM test_questions tq JOIN questions q ON q.id = tq.question_id WHERE tq.test_id = $1', [S.test])).rows;
  // Everyone gets Series wrong; Percentages: 2 of 3 students wrong.
  for (const [i, sid] of S.students.entries()) {
    const a = await pool.query(`INSERT INTO attempts (test_id, student_id, submitted_at, score) VALUES ($1,$2,now(),0) RETURNING id`, [S.test, sid]);
    for (const q of qs) {
      const right = q.topic_id === S.pct && i === 0;
      await pool.query('INSERT INTO responses (attempt_id, question_id, chosen_index, is_correct) VALUES ($1,$2,$3,$4)', [a.rows[0].id, q.id, right ? 0 : 1, right]);
    }
  }
  const first = await request(app).post(`/api/tests/${S.test}/actions`).set(auth(S.owner)).send({ notify: false });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  let list = (await request(app).get(`/api/tests/${S.test}/actions`).set(auth(S.owner))).body.actions;
  assert.ok(list.some((x) => x.topic_id === S.series && x.kind === 'reteach'));
  await pool.query(`UPDATE interventions SET note = 'old wording' WHERE test_id = $1`, [S.test]);

  // The Series questions are taken out of the test.
  await pool.query('DELETE FROM test_questions WHERE test_id = $1 AND question_id = ANY($2::int[])', [S.test, qs.filter((q) => q.topic_id === S.series).map((q) => q.id)]);
  const again = await request(app).post(`/api/tests/${S.test}/actions`).set(auth(S.owner)).send({ notify: false });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.ok(again.body.removed >= 2, JSON.stringify(again.body)); // Series re-teach + Series practice
  assert.ok(again.body.updated >= 1);
  list = (await request(app).get(`/api/tests/${S.test}/actions`).set(auth(S.owner))).body.actions;
  assert.ok(!list.some((x) => x.topic_id === S.series), 'no Series items left');
  assert.ok(list.every((x) => x.note !== 'old wording'), 'existing items get the new wording');
});

test('syllabus: topics with a description (what each covers), from text and from a .txt / .csv file', { skip }, async () => {
  const put = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner))
    .send({ topicIds: [S.pct], add: 'Reasoning: Coding-Decoding — letter and number codes\nReasoning: Series - number and letter series', descriptions: { [S.pct]: 'Basics, successive change' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const by = Object.fromEntries(put.body.topics.map((t) => [t.name, t]));
  assert.equal(by.Percentages.description, 'Basics, successive change');
  assert.equal(by['Coding-Decoding'].description, 'letter and number codes', 'a hyphen inside a name is not a separator');
  assert.equal(by.Series.description, 'number and letter series');
  assert.deepEqual(put.body.topics.map((t) => t.name), ['Percentages', 'Coding-Decoding', 'Series']);

  const bad = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner)).send({ topicIds: [], add: 'just words' });
  assert.equal(bad.status, 400);

  const csv = await request(app).post('/api/classes/syllabus/read-file').set(auth(S.owner))
    .send({ fileName: 'syllabus.csv', text: 'Subject,Topic,Description\nMaths,Averages,"Weighted average, ages"\nEnglish,Cloze Test,' });
  assert.equal(csv.status, 200, JSON.stringify(csv.body));
  assert.equal(csv.body.ai, false);
  assert.equal(csv.body.text, 'Maths: Averages — Weighted average, ages\nEnglish: Cloze Test');

  const free = await request(app).post('/api/classes/syllabus/read-file').set(auth(S.owner)).send({ fileName: 'notes.txt', text: 'Chapter one is about many things\nand more' });
  assert.equal(free.status, 400, 'free-form text needs AI');
  const pdf = await request(app).post('/api/classes/syllabus/read-file').set(auth(S.owner)).send({ fileName: 's.pdf', mediaType: 'application/pdf', data: 'JVBERi0xLjQK' });
  assert.equal(pdf.status, 400);
  assert.match(pdf.body.error, /AI plan/);
  const docx = await request(app).post('/api/classes/syllabus/read-file').set(auth(S.owner)).send({ fileName: 's.docx', mediaType: 'application/msword', data: 'AAAA' });
  assert.match(docx.body.error, /save it as PDF|save as PDF/i);
});

test('syllabus: a second file does not duplicate a topic written under another subject name, nor overwrite its description', { skip }, async () => {
  const before = await request(app).get(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner));
  const ids = before.body.topics.map((t) => t.topic_id);
  const put = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner))
    .send({ topicIds: ids, add: 'General Intelligence (Reasoning): Series — just letter series\nQuantitative Aptitude: Percentages — other words\nGeneral Intelligence & Reasoning: Analogy — word analogy' });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const names = put.body.topics.map((t) => `${t.subject} · ${t.name}`);
  assert.equal(names.filter((n) => n.endsWith('· Series')).length, 1, 'Series once');
  assert.ok(names.includes('Reasoning · Analogy'), 'a new topic under the known subject keeps its spelling');
  const by = Object.fromEntries(put.body.topics.map((t) => [t.name, t]));
  assert.equal(by.Series.description, 'number and letter series', 'existing description kept');
  assert.equal(by.Percentages.description, 'Basics, successive change');
  assert.equal(by.Analogy.description, 'word analogy', 'a new topic gets its description');
  // Editing the description in the box still changes it.
  const edit = await request(app).put(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner))
    .send({ topicIds: put.body.topics.map((t) => t.topic_id), descriptions: { [by.Series.topic_id]: 'Number series, letter series, missing term' } });
  assert.equal(edit.body.topics.find((t) => t.name === 'Series').description, 'Number series, letter series, missing term');
});

test('class plan: holidays get no class, and a day that already has a class counts towards "classes a day"', { skip }, async () => {
  const syl = (await request(app).get(`/api/classes/batches/${S.batch}/syllabus`).set(auth(S.owner))).body;
  const one = await request(app).post(`/api/classes/batches/${S.batch}/plans`).set(auth(S.owner))
    .send({ classDate: '2027-03-01', topicId: syl.topics[0].topic_id }); // a Monday
  assert.equal(one.status, 201, JSON.stringify(one.body));
  const g = await request(app).post(`/api/classes/batches/${S.batch}/plans/generate`).set(auth(S.owner))
    .send({ startDate: '2027-03-01', perDay: 1, includePlanned: true, skipDates: ['2027-03-02'] });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const dates = g.body.classes.map((c) => c.class_date);
  assert.ok(!dates.includes('2027-03-01'), 'Monday already has its one class');
  assert.ok(!dates.includes('2027-03-02'), 'holiday skipped');
  assert.equal(dates[0], '2027-03-03');
  const bad = await request(app).post(`/api/classes/batches/${S.batch}/plans/generate`).set(auth(S.owner)).send({ skipDates: ['25 Dec'] });
  assert.equal(bad.status, 400);
});

test('Super Admin test message is a template (falls back to hello_world); the log stores Meta\'s approved text', { skip }, async () => {
  S.admin = (await request(app).post('/api/admin/login').send({ email: 'admin@waynur.com', password: 'super-secret-pass' })).body.token;
  const c = await request(app).put(`/api/admin/centres/${S.centre}/whatsapp`).set(auth(S.admin)).send({ phoneNumberId: PHONE_ID, accessToken: TOKEN, number: '+91 98140 00000', wabaId: WABA });
  assert.equal(c.status, 200, JSON.stringify(c.body));

  sent.length = 0;
  const r = await request(app).post(`/api/admin/centres/${S.centre}/whatsapp/test`).set(auth(S.admin)).send({ phone: '8725837692' });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'sent', JSON.stringify(r.body));
  assert.equal(r.body.template, 'hello_world');
  assert.match(r.body.note, /wc_connection_test/);
  assert.ok(sent.every((m) => m.type === 'template'), 'never plain text');
  assert.deepEqual(sent.map((m) => m.template.name), ['wc_connection_test', 'hello_world']);

  const st = (await request(app).get(`/api/admin/centres/${S.centre}/whatsapp/templates`).set(auth(S.admin))).body.templates;
  const to = st.find((t) => t.name === 'wc_test_open_v2');
  assert.equal(to.differs, true);
  assert.equal(to.meta_body, OLD_TEST_OPEN);

  const { sendLogged } = await import('../services/whatsapp.js');
  await sendLogged({ centreId: S.centre, phone: '9876500001', kind: 'test_open', template: 'test_open', params: ['Aman', 'wetrwet', 'Gill Academy', 'https://x/go/abc'] });
  const row = (await pool.query(`SELECT body FROM whatsapp_messages WHERE kind = 'test_open' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(row.body, 'Hi Aman, a new test "wetrwet" is open at Gill Academy. Start here: https://x/go/abc All the best!');
});
