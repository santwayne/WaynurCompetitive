// The class planner's rules, without a database or an AI key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanAiClasses, simpleClasses, teachingDates } from '../services/classPlanner.js';

const topics = [
  { topic_id: 1, subject: 'Quant', name: 'Percentages' },
  { topic_id: 2, subject: 'Reasoning', name: 'Syllogism' },
  { topic_id: 3, subject: 'English', name: 'Cloze Test' },
];

test('teaching dates skip days off and fit several classes a day', () => {
  // 2026-12-05 is a Saturday.
  assert.deepEqual(teachingDates('2026-12-05', 3), ['2026-12-05', '2026-12-07', '2026-12-08']);
  assert.deepEqual(teachingDates('2026-12-05', 3, { perDay: 2 }), ['2026-12-05', '2026-12-05', '2026-12-07']);
  assert.deepEqual(teachingDates('2026-12-07', 2, { weekdays: [1, 3, 5] }), ['2026-12-07', '2026-12-09']);
  assert.deepEqual(teachingDates('2026-12-07', 2, { skip: ['2026-12-07'] }), ['2026-12-08', '2026-12-09']);
});

test('the AI answer is checked: known topics only, syllabus order, at most 3 classes a topic', () => {
  const out = cleanAiClasses(topics, { classes: [
    { topic_id: 2, title: 'Syllogism: all / some / no' },
    { topic_id: 1, title: 'Percentages: basics' }, { topic_id: 1, title: 'Percentages: successive change' },
    { topic_id: 1, title: 'x2' }, { topic_id: 1, title: 'x3' },
    { topic_id: 99, title: 'Invented topic' }, { topic_id: 2, title: '' },
  ] });
  assert.deepEqual(out.map((c) => [c.topic_id, c.title]), [
    [1, 'Percentages: basics'], [1, 'Percentages: successive change'], [1, 'x2'],
    [2, 'Syllogism: all / some / no'],
    [3, 'Cloze Test'], // skipped by the AI → still gets its class
  ]);
  assert.equal(cleanAiClasses(topics, { nope: true }), null);
  assert.equal(cleanAiClasses(topics, null), null);
});

test('without AI: one class per topic, named after it', () => {
  assert.deepEqual(simpleClasses(topics).map((c) => c.title), ['Percentages', 'Syllogism', 'Cloze Test']);
});

test('teachingDates: classes already on a day use up "classes a day"', () => {
  assert.deepEqual(teachingDates('2026-12-07', 3, { taken: { '2026-12-07': 1 } }), ['2026-12-08', '2026-12-09', '2026-12-10']);
  assert.deepEqual(teachingDates('2026-12-07', 3, { perDay: 2, taken: { '2026-12-07': 1 } }), ['2026-12-07', '2026-12-08', '2026-12-08']);
  assert.deepEqual(teachingDates('2026-12-24', 2, { skip: ['2026-12-25'] }), ['2026-12-24', '2026-12-26']);
});
