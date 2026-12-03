// Subject names that mean the same subject, and the register note shown to teachers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subjectKey } from '../routes/syllabus.js';
import { cleanNote } from '../services/attendance.js';

test('subjectKey: the same subject written differently', () => {
  const r = subjectKey('Reasoning');
  for (const s of ['General Intelligence (Reasoning)', 'General Intelligence & Reasoning', 'general intelligence', 'Logical Reasoning']) assert.equal(subjectKey(s), r, s);
  assert.equal(subjectKey('Maths'), subjectKey('Quantitative Aptitude'));
  assert.equal(subjectKey('English Language'), subjectKey('English'));
  assert.equal(subjectKey('General Awareness'), subjectKey('GK'));
  assert.notEqual(subjectKey('Reasoning'), subjectKey('English'));
  assert.equal(subjectKey('Computer Knowledge'), 'computer knowledge', 'unknown subjects compare as before');
});

test('cleanNote: no database ids in the note a teacher reads', () => {
  assert.equal(cleanNote("Student 'test' (id 155) has no roll number; row cannot be matched."), "Student 'test' has no roll number; row cannot be matched.");
  assert.equal(cleanNote('Check id: 42 and NOOR'), 'Check and NOOR');
  assert.equal(cleanNote('Roll 101 unclear'), 'Roll 101 unclear');
  assert.equal(cleanNote(null), '');
});
