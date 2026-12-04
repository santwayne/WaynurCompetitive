// Profile page and white-label branding (4 Dec 2026).
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/wc_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DB = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL = DB;
process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
delete process.env.ANTHROPIC_API_KEY;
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
  await pool.query(fs.readFileSync(path.join(here, '../models/schema.sql'), 'utf8'));
});
after(async () => { if (pool) await pool.end(); });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const S = {};
// 1×1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const svg = (body) => `data:image/svg+xml;base64,${Buffer.from(body).toString('base64')}`;

test('set-up: centre, teacher, student', { skip }, async () => {
  const r = await request(app).post('/api/auth/signup').send({ centreName: 'Brar Academy', name: 'Owner One', email: 'o@brar.in', password: 'password123' });
  assert.equal(r.status, 201);
  S.owner = r.body.token; S.centreId = r.body.user.centre.id; S.code = r.body.user.centre.code;
  assert.equal(r.body.user.centre.logo_url, null, 'no logo yet');
  await request(app).post('/api/centre/staff').set(auth(S.owner)).send({ name: 'Tina', email: 't@brar.in', password: 'password123', role: 'teacher', phone: '9876511111' });
  S.teacher = (await request(app).post('/api/auth/login').send({ email: 't@brar.in', password: 'password123' })).body.token;
  assert.equal((await request(app).post('/api/auth/change-password').set(auth(S.teacher)).send({ currentPassword: 'password123', newPassword: 'tina-own-pass' })).status, 200);
  const b = await request(app).post('/api/centre/batches').set(auth(S.owner)).send({ name: 'B1' });
  await request(app).post(`/api/centre/batches/${b.body.batch.id}/students/import`).set(auth(S.owner)).send({ csv: 'name,phone\nSonu,9876522222' });
  const s = await request(app).post('/api/auth/student-login').send({ centreCode: S.code, phone: '9876522222', password: '9876522222' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  S.student = s.body.token;
});

test('logo: owner uploads, everyone after login gets the URL, image is served safely', { skip }, async () => {
  assert.equal((await request(app).put('/api/centre/logo').set(auth(S.teacher)).send({ dataUrl: PNG })).status, 403, 'teacher cannot');
  const bad = await request(app).put('/api/centre/logo').set(auth(S.owner)).send({ dataUrl: 'data:image/png;base64,aGVsbG8=' });
  assert.equal(bad.status, 400, 'not really an image');
  const evil = await request(app).put('/api/centre/logo').set(auth(S.owner)).send({ dataUrl: svg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
  assert.equal(evil.status, 400, 'SVG with a script is refused');
  const big = await request(app).put('/api/centre/logo').set(auth(S.owner)).send({ dataUrl: `data:image/png;base64,${Buffer.alloc(2 * 1024 * 1024 + 10).toString('base64')}` });
  assert.equal(big.status, 400);
  assert.match(big.body.error, /2 MB/);

  const up = await request(app).put('/api/centre/logo').set(auth(S.owner)).send({ dataUrl: PNG });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const url = up.body.centre.logo_url;
  assert.match(url, new RegExp(`^/api/branding/logo/${S.centreId}\\?v=\\d+$`));

  const img = await request(app).get(url);
  assert.equal(img.status, 200);
  assert.equal(img.headers['content-type'], 'image/png');
  assert.match(img.headers['content-security-policy'], /sandbox/);
  assert.match(img.headers['cache-control'], /immutable/);

  const me = await request(app).get('/api/auth/me').set(auth(S.student));
  assert.equal(me.body.centre.logo_url, url, 'student sees the logo after login');
  const login = await request(app).post('/api/auth/student-login').send({ centreCode: S.code, phone: '9876522222', password: '9876522222' });
  assert.equal(login.body.student.centre.logo_url, url);
  assert.equal((await request(app).get('/api/auth/me').set(auth(S.teacher))).body.centre.logo_url, url);
  // The public centre lookup (student login page) never carries branding.
  assert.equal((await request(app).get(`/api/auth/centre/${S.code}`)).body.centre.logo_url, undefined);

  const ok = await request(app).put('/api/centre/logo').set(auth(S.owner)).send({ dataUrl: svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#c33"/></svg>') });
  assert.equal(ok.status, 200, 'plain SVG is fine');
  assert.equal((await request(app).get(ok.body.centre.logo_url)).headers['content-type'], 'image/svg+xml');

  const del = await request(app).delete('/api/centre/logo').set(auth(S.owner));
  assert.equal(del.body.centre.logo_url, null);
  assert.equal((await request(app).get(`/api/branding/logo/${S.centreId}`)).status, 404);
});

test('institute name: owner only', { skip }, async () => {
  assert.equal((await request(app).patch('/api/centre/settings').set(auth(S.teacher)).send({ name: 'X' })).status, 403);
  const r = await request(app).patch('/api/centre/settings').set(auth(S.owner)).send({ name: 'Brar IAS Academy' });
  assert.equal(r.body.centre.name, 'Brar IAS Academy');
  assert.equal((await request(app).get('/api/auth/me').set(auth(S.student))).body.centre.name, 'Brar IAS Academy');
});

test('profile: locked fields for teacher and student, owner can edit, email needs the password', { skip }, async () => {
  const me = await request(app).get('/api/auth/me').set(auth(S.teacher));
  assert.equal(me.body.user.phone, '9876511111');
  assert.equal(me.body.user.role, 'teacher');
  assert.equal((await request(app).patch('/api/auth/profile').set(auth(S.teacher)).send({ name: 'Tina K' })).status, 403);
  assert.equal((await request(app).patch('/api/auth/profile').set(auth(S.teacher)).send({ phone: '9876500000' })).status, 403);
  // Sending the unchanged locked values with an email change is fine (the form sends everything).
  const noPw = await request(app).patch('/api/auth/profile').set(auth(S.teacher)).send({ name: 'Tina', email: 'tina@brar.in' });
  assert.equal(noPw.status, 400);
  assert.match(noPw.body.error, /current password/);
  assert.equal((await request(app).patch('/api/auth/profile').set(auth(S.teacher)).send({ email: 'o@brar.in', currentPassword: 'tina-own-pass' })).status, 400, 'taken');
  const ok = await request(app).patch('/api/auth/profile').set(auth(S.teacher)).send({ name: 'Tina', email: 'tina@brar.in', currentPassword: 'tina-own-pass' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await request(app).post('/api/auth/login').send({ email: 'tina@brar.in', password: 'tina-own-pass' })).status, 200);

  const own = await request(app).patch('/api/auth/profile').set(auth(S.owner)).send({ name: 'Owner Brar', phone: '+91 98765 33333' });
  assert.equal(own.status, 200);
  assert.equal(own.body.user.name, 'Owner Brar');
  assert.equal(own.body.user.phone, '9876533333');

  assert.equal((await request(app).patch('/api/auth/profile').set(auth(S.student)).send({ name: 'Other' })).status, 403);
  assert.equal((await request(app).patch('/api/auth/profile').set(auth(S.student)).send({ email: 'nope' })).status, 400);
  const st = await request(app).patch('/api/auth/profile').set(auth(S.student)).send({ email: 'sonu@mail.com' });
  assert.equal(st.body.student.email, 'sonu@mail.com');
  assert.equal(st.body.student.phone, '9876522222');
});
