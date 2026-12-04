# Waynur Competitive

Teaching-intelligence software for coaching centres that prepare students for government exams (SSC, Railways, Banking, Police, State PSC).

It runs the **Waynur Loop** on every class:

1. **Teach**: the teacher takes the class as usual.
2. **Check**: a 10-minute exit ticket, taken on the phone or on paper.
3. **Diagnose**: accuracy for each topic and each student, the most-missed question, and who is weak (below 50%).
4. **Intervene**: a next-class re-teach list, plus a 5-question practice set for each weak student, with hints from the centre's own notes. Practice links go out on WhatsApp.
5. **Verify**: a one-click parallel re-test on fresh questions, compared only for the students who took both tests.

Marking follows the exam pattern of the batch, e.g. SSC CGL +2 / −0.5 and RRB NTPC +1 / −1/3. Marks can be typed as fractions ("1/3") and are stored to 8 decimals; only a student's total is rounded to 2 decimals. Shared patterns are seeded and kept by the Waynur team; each centre can add, edit and delete its own on the **Exam patterns** page (owner / academic head), or copy a shared one and change its marking.

A batch can have **sections** (e.g. Morning / Evening, A / B). Each student sits in at most one section of a batch, and a test is for the whole batch or for one section only: only that section gets the WhatsApp link, sees the test, and counts in its diagnosis.

## Stack
- **backend/**: Node 20 + Express (ESM), Postgres, JWT, with optional Claude API calls for hints and wording. The Claude API key and model are set in the Super Admin panel (**Claude AI**, stored encrypted), falling back to `ANTHROPIC_API_KEY` / `AI_AUTOMATION_MODEL` on the server. If there is no key, the app falls back to plain templates. AI calls are capped per centre per day.
- **frontend/**: React 18 + Vite + Tailwind, with the same look as Waynur. The student screens are made for phones.

A single database serves many centres. Every query is scoped by the `centre_id` in the signed-in token, never by a value from the request.

## Syllabus, classes, attendance, progress
- **Syllabus**: the owner / academic head uploads each batch's topics in teaching order (Batch → Syllabus & classes), or presses **Load sample syllabus** (SSC CGL / CHSL: Quant, Reasoning, English, GK, 10 topics each; `backend/data/sampleSyllabus.js`) to try it out. **Upload syllabus file** reads a PDF, a photo of a printed syllabus, a .txt or a .csv (`Subject,Topic,Description`) into the box for checking: a file already in `Subject: Topic — what it covers` lines is read without AI; PDFs, photos and free-form text are read by Claude (AI plan). Word files: save as PDF first. Each topic has a description (what it covers), saved as the topic's notes and used by the class planner and the AI tutor.
- **Attendance from a register photo**: on the Batches page, pick any batch you can see and take the photo; its attendance page opens with the absent students ticked for checking.
- **Class plan**: after a syllabus is saved, **Make class plan with AI** drafts a date-wise table (date, subject, topic, what is taught, status) on the chosen teaching days. Claude only decides how many classes a topic needs and words them; dates and topics are always the app's. Without AI it is one class per topic. The owner or teacher edits the table, then saves it.
- **Class status**: Planned, In progress or Completed, set on the batch page or in **My classes** on the teacher's dashboard. Syllabus coverage ("X of Y") counts Completed classes.
- **Batch teachers** (Batch page): they approve what goes to parents. No teacher set = the owner approves. A teacher (role Teacher) only sees and changes the batches they are ticked under, with those batches' students, tests and classes, in the panel, in the API and on WhatsApp.
- **Attendance**: tick absent students in the panel, or read them from a photo of the paper register (Claude, AI plan). On WhatsApp a teacher just sends the photo to the centre's number; the bot asks which batch if needed, replies with the absent list, and parents of absent students get `wc_absent_parent` only after the teacher replies **OK** (`ABSENT 4,7` / `NONE` corrects the list). Photos are never stored.
- **Progress report**: made automatically from 10:00 IST on the 1st of every month for last month (retried to the 5th; `PROGRESS_REPORTS=off` disables), with a short note per student written by Claude (plain note without AI). It goes to the batch teacher (`wc_teacher_approval_v2`); parents get `wc_progress_report` only after **OK** (WhatsApp or panel). One report per batch per month.

## WhatsApp-first (same model as Waynur)
Each centre sends from its own WhatsApp Business number, connected by the Waynur team from the Super Admin panel (token stored encrypted). Nothing needs a password for daily use:

| Who | Gets on WhatsApp | Can send |
|---|---|---|
| Student | a link that opens each new test, and their practice set (short links `…/go/<20 characters>` stored in `magic_links`, log them in, 72 h; opening or previewing a link does not use it up; a refused link is logged as `[magic] … <reason>` in the server log) | any message → their open tests and practice; login code (`wc_login_otp`) |
| Parent | a welcome when the student is added (`wc_parent_welcome`), score and weak topics after every test, an absent message (after the teacher's OK), the monthly progress report (after the teacher's OK) | `REPORT` → latest results |
| Teacher (number saved under Team) | summary + re-teach list when the next-class plan is made; the monthly progress report to approve | `TESTS`, `REPORT 12`, `PLAN 12`, `PUBLISH 12`, `RETEST 12`, a register photo, `ABSENT 4,7`, `NONE`, `OK 15`, `NO 15`, `CLASSES` |

Every message is logged (`whatsapp_messages`) and sent at most once per person. Without a connection, messages are logged as *skipped*. Templates to create in Meta are in `backend/services/waTemplates.js` and on the Super Admin → WhatsApp set-up page. Webhook: `https://<domain>/api/whatsapp/webhook` (needs `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`).

## Super Admin panel (`/admin`)
For the Waynur team: all centres with usage, create a centre + owner, plan (trial / basic / AI), valid-until date and student limit (both required; a trial runs at most `TRIAL_MAX_DAYS`, default 30), AI calls per day, suspend, reset a staff password, connect the centre's WhatsApp (checked with Meta before saving), WhatsApp log, shared exam patterns.

Create the first Super Admin on the server:
```bash
cd backend && SUPER_ADMIN_PASSWORD='a long password' npm run create-admin -- admin@waynur.com "Pankaj Thakur"
```
A suspended centre, or one whose plan has ended, cannot log in (staff or students). Public sign-up gives a trial (`TRIAL_DAYS`, `TRIAL_STUDENT_LIMIT`); set `PUBLIC_SIGNUP=false` to allow only Super Admin set-up.

## Profile and white-label branding
- **My profile** (`/profile`, every role: student, teacher, academic head, owner): full name, phone, email, role, institute logo with "Powered by Waynur Competitive", and change password. Name and institute are locked for everyone but the owner. A teacher's phone is their WhatsApp number and a student's mobile is their login, so the owner changes those too. Staff must enter their current password to change their login email. Students can add an optional email.
- **Settings** (`/settings`, owner only): institute name and city, plus the logo upload (PNG / JPG / WEBP / SVG, max 2 MB, best about 4 : 1). It shows a preview of the header on a computer and on a phone, and of the pre-login screen. The type is checked from the file bytes, and SVGs with scripts or links are refused. The logo is stored in `centre_logos` and served from `/api/branding/logo/<centre id>?v=<time>` (public, cached, sandboxed).
- **Rule**: before login every screen shows only Waynur Competitive branding. After login, every portal shows the institute's logo (or its name as text if there is no logo) with "Powered by Waynur Competitive" under it. The header refreshes the name and logo from `/api/auth/me` on each page load, so a change shows up without logging in again.
- **Waynur Competitive logo**: `frontend/public/waynur-competitive-logo.png` (512 px) and `waynur-competitive-mark.png` (96 px, used in the header and "Powered by"), plus `favicon.ico` and `apple-touch-icon.png`. The Android launcher icons and splash screen in `mobile/android/app/src/main/res` are made from the same logo.
- **Phones / Android app**: the header and footer are padded for the status bar, notch and navigation bar (`viewport-fit=cover` + `env(safe-area-inset-*)`). The Android app (`mobile/`, `MainActivity.java`) also keeps the WebView inside the system bars and above the keyboard on Android 15. **That part needs a new APK build.**

## Roles
| Who | Can |
|---|---|
| Owner | everything, and only the owner adds staff and changes staff WhatsApp numbers |
| Academic head | batches, approving and merging questions/topics, tests (not staff) |
| Teacher | batches, tests, diagnosis, next-class plan; questions they add stay drafts until approved |
| Student | logs in at `/s/<centre code>` (a random 6-character code, shown on the Batches page) with mobile number and password (the mobile number, unless the centre set one when adding the student or later under Edit; the student can change it); takes tests, sees results, does practice |

Staff whose password was set by someone else (the owner, or the Super Admin) must choose their own on first login. Teachers see colleagues' names and roles, not their emails and numbers.

## Run locally
```bash
# 1. Postgres: create a database, then
cd backend
cp .env.example .env        # fill DATABASE_URL and JWT_SECRET (openssl rand -hex 32)
npm install
npm run migrate             # idempotent; safe on every deploy
npm run seed                # optional demo centre (prints the logins)
npm run dev                 # API on :4100

cd ../frontend
npm install
npm run dev                 # http://localhost:5174 (proxies /api to :4100)
```

## Tests
```bash
cd backend
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/wc_test npm test
```
There are unit tests for the loop rules and the class planner, and end-to-end API tests (14 of them for the Super Admin panel and WhatsApp, against a fake Meta API). The end-to-end tests cover signup, the full loop, paper marking, late submits, data from another centre, and the teacher/lead permissions. **The test database is wiped on every run**, so never point TEST_DATABASE_URL at real data.

## Deploy (one small server)
```bash
cd backend && npm ci --omit=dev && npm run migrate
pm2 start server.js --name waynur-competitive --update-env
cd ../frontend && npm ci && npm run build      # serve frontend/dist with nginx
```
nginx should serve `frontend/dist` and send `/api/` to `127.0.0.1:4100`. Set `CORS_ORIGINS` only if the frontend is on a different domain.

On the live server nginx serves `/var/www/waynur-competitive`, so after `npm run build` copy the build there:
```bash
sudo rsync -a --delete ~/WaynurCompetitive/frontend/dist/ /var/www/waynur-competitive/
```
So that browsers pick up a new build without a hard refresh, never cache `index.html` (the hashed files in `assets/` can be cached for long). In the nginx `server` block:
```nginx
location = /index.html { add_header Cache-Control "no-cache"; }
location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; }
location / { try_files $uri /index.html; }
```

## CSV formats
- Students (into a batch): `name,phone,roll_no,parent_phone,parent_name` (parent columns optional)
- Questions: `subject,topic,question,option_a,option_b,option_c,option_d,answer,explanation,difficulty` (answer = A–D, required; difficulty = 1 easy / 2 medium / 3 hard, or the words, empty = medium)

Topics match ignoring case, spaces and a plural "s" ("Maths / Percentage" = "math / Percentages"); older duplicates can be merged on the Question bank page.

Imports are all-or-nothing, and errors name the row (e.g. "Row 7: phone is not a 10-digit mobile number").

## Loop thresholds
These can be changed in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `LOOP_STUDENT_WEAK_BELOW` | 50 | a student is weak in a topic below this % |
| `LOOP_TOPIC_WEAK_BELOW` | 60 | a topic is re-taught if batch accuracy is below this % |
| `LOOP_SHARED_SHARE` | 40 | …or if this % of students are weak in it |
| `LOOP_PRACTICE_SIZE` | 5 | questions per practice set |

Check each exam pattern's marks and timing against the latest official notification before a batch relies on it.
