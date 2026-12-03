// The WhatsApp message templates this app sends. Each one must exist and be
// approved on EVERY centre's WhatsApp Business Account with exactly this
// name, category, language and variable order. The Super Admin panel creates
// them all through Meta's API (Centre → WhatsApp → Create templates; also
// automatically when a number is connected with its WABA ID) and shows their
// approval status. Meta rejects a body that starts or ends with a variable,
// so every body has plain words before {{1}} and after the last one.
// Changing a body here does NOT change a template Meta already approved:
// add a new name instead (sending uses the name and the variable count).
//
// Language: WA_TEMPLATE_LANG (default "en"). If a centre wants Hindi,
// create the same names in Hindi and set the language for that server.

export const TEMPLATES = {
  test_open: {
    // v2 (3 Dec 2026): Meta reclassified wc_test_open as MARKETING; this wording was approved as UTILITY.
    name: 'wc_test_open_v2',
    category: 'UTILITY',
    body: 'Hi {{1}}, your test "{{2}}" at {{3}} is now open. Open your test here: {{4}} This link expires in 3 days.',
    example: ['Aman', 'Percentages exit ticket', 'Gill Academy', 'https://competitive.waynur.com/go/abc123'],
    sentTo: 'Students in the batch, when a teacher publishes an online test',
  },
  practice: {
    // v2 (3 Dec 2026): approved as UTILITY; the old wc_practice text ended in "All the best!".
    name: 'wc_practice_v2',
    category: 'UTILITY',
    body: 'Hi {{1}}, your teacher at {{2}} has assigned practice questions on {{3}} for you. Open your practice set: {{4}} This link expires in 3 days.',
    example: ['Aman', 'Gill Academy', 'Time & Work', 'https://competitive.waynur.com/go/abc123'],
    sentTo: 'Each weak student, when the teacher creates the next-class plan',
  },
  result_parent: {
    name: 'wc_result_parent',
    category: 'UTILITY',
    body: 'Result from {{1}}: {{2}} scored {{3}} in "{{4}}". Topics to work on: {{5}}. Reply REPORT any time to see the latest results.',
    example: ['Gill Academy', 'Aman', '8 / 12', 'Percentages exit ticket', 'Time & Work'],
    sentTo: "The student's parent, when a test is submitted or paper marks are entered",
  },
  teacher_report: {
    name: 'wc_teacher_report',
    category: 'UTILITY',
    body: 'Update from {{1}}: "{{2}}" is ready. {{3}} students submitted. Re-teach next class: {{4}}. Reply REPORT {{5}} for details.',
    example: ['Gill Academy', 'Percentages exit ticket', '28 of 30', 'Time & Work (41%)', '12'],
    sentTo: 'The teacher who made the test, when the next-class plan is created',
  },
  parent_welcome: {
    name: 'wc_parent_welcome',
    category: 'UTILITY',
    body: 'Hello {{1}}, {{2}} has been enrolled at {{3}} ({{4}}). You will get test results and topics to work on here on WhatsApp. Reply REPORT any time to see the latest results.',
    example: ['Mr Gill', 'Aman Gill', 'Gill Academy', 'SSC CGL Morning'],
    sentTo: "The student's parent, when the centre adds the student with a parent number (or adds/changes the parent number later)",
  },
  absent_parent: {
    name: 'wc_absent_parent',
    category: 'UTILITY',
    body: 'Attendance from {{1}}: {{2}} was absent from the {{3}} class on {{4}}. If this is not right, please contact the centre.',
    example: ['Gill Academy', 'Aman Gill', 'SSC CGL Morning', '1 Dec 2026'],
    sentTo: "The parent of each absent student, when the teacher saves the day's attendance and presses Send",
  },
  progress_report: {
    name: 'wc_progress_report',
    category: 'UTILITY',
    body: 'Progress report from {{1}} for {{2}} ({{3}}). Attendance: {{4}}. Tests: {{5}}. Teacher\'s note: {{6}} Reply REPORT any time to see the latest results.',
    example: ['Gill Academy', 'Aman Gill', 'November 2026', '18 of 20 classes (90%)', '4 tests, average 62%', 'Good progress in Reasoning; needs more practice in Time & Work.'],
    sentTo: "Each student's parent, after the batch teacher says OK to the monthly report (made automatically on the 1st of every month)",
  },
  teacher_approval: {
    // v2 (3 Dec 2026): Meta reclassified wc_teacher_approval as MARKETING; this wording was approved as UTILITY.
    name: 'wc_teacher_approval_v2',
    category: 'UTILITY',
    body: 'Approval needed at {{1}}: {{2}} is waiting for your review before it is sent to parents. Summary: {{3}} Reply OK {{4}} to send it to parents, or NO to stop it.',
    example: ['Gill Academy', 'The November 2026 progress report for SSC CGL Morning (28 students)', 'Average attendance 86%, average test score 61%. See it: https://competitive.waynur.com/batch/3/progress?month=2026-11', '15'],
    sentTo: 'The batch teacher (or the owner if the batch has no teacher) on the 1st of every month; parents get the report only after OK',
  },
  connection_test: {
    name: 'wc_connection_test',
    category: 'UTILITY',
    body: 'Hello from {{1}}: this is a test message from Waynur Competitive. WhatsApp is connected and working, no reply is needed.',
    example: ['Gill Academy'],
    sentTo: 'Only the number a Super Admin types under "Send test message" (a template, so it arrives even if that number never messaged the centre)',
  },
  otp: {
    name: 'wc_login_otp',
    category: 'AUTHENTICATION',
    body: '{{1}} is your verification code. (Meta writes this text itself; pick "Copy code" button.)',
    example: ['482913'],
    sentTo: 'A student who logs in with "Get code on WhatsApp"',
  },
};

export const templateLang = () => process.env.WA_TEMPLATE_LANG || 'en';

/** The body Meta's "create template" API expects for one of our templates. */
export function templateCreateBody(key) {
  const t = TEMPLATES[key];
  const base = { name: t.name, language: templateLang(), category: t.category };
  if (t.category === 'AUTHENTICATION') {
    // Meta writes an authentication template's text itself; we only choose the options.
    return {
      ...base,
      components: [
        { type: 'BODY', add_security_recommendation: true },
        { type: 'FOOTER', code_expiration_minutes: 10 },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
      ],
    };
  }
  return { ...base, components: [{ type: 'BODY', text: t.body, example: { body_text: [t.example] } }] };
}
