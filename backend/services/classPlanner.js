import { askJSON } from './aiText.js';
import { takeQuota } from './aiLoop.js';

// Turns a batch's syllabus into a date-wise class plan (a draft: nothing is
// saved here; the owner / teacher edits the table and saves it).
//
// Claude only decides how many classes each topic needs (1–3) and words what
// is taught in each class. The dates, the order of topics and the topic ids
// are always ours, so an odd AI answer can never put a class on a wrong day
// or invent a topic. No key, over the daily cap or a bad answer → one class
// per topic, named after the topic.

const MAX_CLASSES = 300;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/**
 * The next `count` teaching dates from `start` (inclusive) on the given weekdays, `perDay` classes a day.
 * `skip`: holidays. `taken`: { 'YYYY-MM-DD': classes already planned that day } (they use up perDay).
 */
export function teachingDates(start, count, { weekdays = [1, 2, 3, 4, 5, 6], perDay = 1, skip = [], taken = {} } = {}) {
  const days = new Set(weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6]);
  const off = new Set(skip);
  const out = [];
  let d = start;
  for (let guard = 0; out.length < count && guard < 3000; guard += 1) {
    if (days.has(weekday(d)) && !off.has(d)) for (let k = taken[d] || 0; k < perDay && out.length < count; k += 1) out.push(d);
    d = addDays(d, 1);
  }
  return out;
}

/** Rule-based plan: one class per topic, titled with the topic name. */
export function simpleClasses(topics) {
  return topics.map((t) => ({ topic_id: t.topic_id, title: t.name }));
}

/** Checks Claude's answer: only known topics, in syllabus order, 1–3 classes each, short titles. */
export function cleanAiClasses(topics, answer) {
  const list = Array.isArray(answer?.classes) ? answer.classes : null;
  if (!list) return null;
  const byTopic = new Map();
  for (const c of list) {
    const id = Number(c?.topic_id);
    const title = typeof c?.title === 'string' ? c.title.trim().replace(/\s+/g, ' ').slice(0, 200) : '';
    if (!Number.isInteger(id) || !title) continue;
    byTopic.set(id, [...(byTopic.get(id) || []), title]);
  }
  const out = [];
  for (const t of topics) {
    const titles = (byTopic.get(t.topic_id) || []).slice(0, 3);
    if (!titles.length) titles.push(t.name); // a topic the AI skipped still gets its class
    for (const title of titles) out.push({ topic_id: t.topic_id, title });
  }
  return out.length ? out : null;
}

/**
 * topics: the batch's syllabus rows still to teach [{ topic_id, subject, name }] in order.
 * Returns { classes: [{ class_date, topic_id, subject, topic, title, status }], ai: bool }.
 */
export async function draftClassPlan(centreId, { batchName, topics, start, weekdays, perDay, skipDates = [], taken = {} }) {
  if (!topics.length) return { classes: [], ai: false };
  let classes = null;
  let ai = false;
  if (await takeQuota(centreId, 'class_plan')) {
    const answer = await askJSON({
      system: 'You plan classes for a coaching centre that prepares students for Indian government exams (SSC, Railways, Banking). '
        + 'You get the batch syllabus in teaching order. Decide how many classes (1 to 3, each about 1 hour) each topic needs: '
        + '1 for a small topic, 2 or 3 for a big one (e.g. Percentages, Reading Comprehension, Modern History). '
        + 'For each class write a short title (max 70 characters) saying what is taught in it, starting with the topic name, '
        + 'e.g. "Percentages: basics and successive change". Keep the topics in the given order and do not add topics. '
        + 'Return {"classes": [{"topic_id": <number>, "title": "<title>"}]} with the classes in teaching order.',
      payload: { batch: batchName, topics: topics.map((t) => ({ topic_id: t.topic_id, subject: t.subject, topic: t.name, ...(t.description ? { covers: String(t.description).slice(0, 300) } : {}) })) },
      maxTokens: Math.min(8000, 300 + topics.length * 90),
    });
    classes = cleanAiClasses(topics, answer);
    ai = Boolean(classes);
  }
  if (!classes) classes = simpleClasses(topics);
  classes = classes.slice(0, MAX_CLASSES);
  const dates = teachingDates(start, classes.length, { weekdays, perDay, skip: skipDates, taken });
  const byId = new Map(topics.map((t) => [t.topic_id, t]));
  return {
    ai,
    classes: classes.map((c, i) => ({
      class_date: dates[i], topic_id: c.topic_id, subject: byId.get(c.topic_id)?.subject ?? null,
      topic: byId.get(c.topic_id)?.name ?? null, title: c.title, status: 'planned',
    })),
  };
}

export { DAY_NAMES };
