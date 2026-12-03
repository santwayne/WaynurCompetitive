// Creating every WhatsApp message template in Meta from the Super Admin panel.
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
delete process.env.ANTHROPIC_API_KEY;
const skip = !DB && 'set TEST_DATABASE_URL to run the API tests';

const PHONE_ID = '1234567890123';
const WABA = '555000111222';
const TOKEN = 'EAAGtesttoken0000xyz';
// What Meta already holds for this account: one approved, one rejected-for-another-reason elsewhere.
let metaTemplates = [{ name: 'wc_test_open_v2', language: 'en', status: 'APPROVED', category: 'UTILITY' }];
const created = [];
let fake;
function startFake() {
  return new Promise((resolve) => {
    fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'bad token' } })); }
        if (req.method === 'GET' && req.url.startsWith(`/${PHONE_ID}`)) return res.end(JSON.stringify({ display_phone_number: '+91 98140 00000', verified_name: 'Sybase' }));
        if (req.url.startsWith(`/${WABA}/message_templates`)) {
          if (req.method === 'GET') return res.end(JSON.stringify({ data: metaTemplates }));
          const b = JSON.parse(body);
          if (b.name === 'wc_result_parent') { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'Invalid parameter' } })); }
          created.push(b);
          metaTemplates = [...metaTemplates, { name: b.name, language: b.language, status: 'PENDING', category: b.category }];
          return res.end(JSON.stringify({ id: String(900 + created.length), status: 'PENDING', category: b.category }));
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
  await pool.query(fs.readFileSync(path.join(here, '../models/schema.sql'), 'utf8'));
  const bcrypt = (await import('bcryptjs')).default;
  await pool.query(`INSERT INTO super_admins (name, email, password_hash) VALUES ('P', 'admin@waynur.com', $1)`, [await bcrypt.hash('super-secret-pass', 10)]);
});
after(async () => { if (pool) await pool.end(); if (fake) fake.close(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const S = {};

test('every template body is one Meta accepts: no variable at the very start or end, examples match', async () => {
  const { TEMPLATES, templateCreateBody } = await import('../services/waTemplates.js');
  for (const [key, t] of Object.entries(TEMPLATES)) {
    const b = templateCreateBody(key);
    assert.equal(b.name, t.name);
    if (t.category === 'AUTHENTICATION') {
      assert.deepEqual(b.components.map((c) => c.type), ['BODY', 'FOOTER', 'BUTTONS']);
      assert.equal(b.components[2].buttons[0].otp_type, 'COPY_CODE');
      continue;
    }
    const nums = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    const unique = [...new Set(nums)];
    assert.deepEqual(unique, unique.map((_, i) => i + 1), `${t.name}: variables numbered 1..n in order`);
    assert.equal(nums.length, unique.length, `${t.name}: no variable used twice`);
    assert.equal(t.example.length, unique.length, `${t.name}: one example per variable`);
    assert.ok(!/^\s*\{\{/.test(t.body), `${t.name} starts with a variable`);
    assert.ok(!/\{\{\d+\}\}[\s.!?]*$/.test(t.body), `${t.name} ends with a variable`);
    assert.deepEqual(b.components[0].example.body_text, [t.example]);
  }
});

test('set-up: a centre connected without the WABA ID', { skip }, async () => {
  const r = await request(app).post('/api/auth/signup').send({ centreName: 'Sybase', name: 'R', email: 'o@sy.in', password: 'password123' });
  S.centre = r.body.user.centre.id;
  S.admin = (await request(app).post('/api/admin/login').send({ email: 'admin@waynur.com', password: 'super-secret-pass' })).body.token;
  const c = await request(app).put(`/api/admin/centres/${S.centre}/whatsapp`).set(auth(S.admin)).send({ phoneNumberId: PHONE_ID, accessToken: TOKEN, number: '+91 98140 00000' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.templates, null, 'no WABA ID → nothing created');
  const s = await request(app).get(`/api/admin/centres/${S.centre}/whatsapp/templates`).set(auth(S.admin));
  assert.equal(s.status, 400);
  assert.match(s.body.error, /WhatsApp Business Account ID/);
});

test('adding the WABA ID creates every missing template; existing ones are left alone; errors are reported', { skip }, async () => {
  const c = await request(app).put(`/api/admin/centres/${S.centre}/whatsapp`).set(auth(S.admin)).send({ phoneNumberId: PHONE_ID, number: '+91 98140 00000', wabaId: WABA });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const { TEMPLATES } = await import('../services/waTemplates.js');
  const total = Object.keys(TEMPLATES).length;
  const byName = Object.fromEntries(c.body.templates.map((t) => [t.name, t]));
  assert.equal(byName.wc_test_open_v2.action, 'exists');
  assert.equal(byName.wc_test_open_v2.status, 'APPROVED');
  assert.equal(byName.wc_result_parent.action, 'error');
  assert.match(byName.wc_result_parent.error, /Invalid parameter/);
  assert.equal(created.length, total - 2);
  assert.ok(created.every((b) => b.language === 'en'));
  const otp = created.find((b) => b.name === 'wc_login_otp');
  assert.equal(otp.category, 'AUTHENTICATION');
  const absent = created.find((b) => b.name === 'wc_absent_parent');
  assert.match(absent.components[0].text, /^Attendance from \{\{1\}\}/);

  // Status from Meta; pressing again creates only what is still missing.
  const s = await request(app).get(`/api/admin/centres/${S.centre}/whatsapp/templates`).set(auth(S.admin));
  assert.equal(s.body.templates.find((t) => t.name === 'wc_absent_parent').status, 'PENDING');
  assert.equal(s.body.templates.find((t) => t.name === 'wc_result_parent').status, 'MISSING');
  const again = await request(app).post(`/api/admin/centres/${S.centre}/whatsapp/templates`).set(auth(S.admin));
  assert.equal(again.status, 200);
  assert.equal(created.length, total - 2, 'nothing created twice');
  assert.equal(again.body.templates.filter((t) => t.action === 'error').length, 1);
});

test('status shows the category Meta holds, and flags a utility template Meta made marketing', { skip }, async () => {
  metaTemplates.find((t) => t.name === 'wc_test_open_v2').category = 'MARKETING';
  const s = await request(app).get(`/api/admin/centres/${S.centre}/whatsapp/templates`).set(auth(S.admin));
  const open = s.body.templates.find((t) => t.name === 'wc_test_open_v2');
  assert.equal(open.category, 'MARKETING');
  assert.equal(open.category_changed, true);
  const otp = s.body.templates.find((t) => t.name === 'wc_login_otp');
  assert.equal(otp.category_changed, false);
  metaTemplates.find((t) => t.name === 'wc_test_open_v2').category = 'UTILITY';
});

test('only the Super Admin can do this', { skip }, async () => {
  const owner = (await request(app).post('/api/auth/login').send({ email: 'o@sy.in', password: 'password123' })).body.token;
  assert.equal((await request(app).post(`/api/admin/centres/${S.centre}/whatsapp/templates`).set(auth(owner))).status, 403);
});
