import { bad } from './util.js';

// The syllabus as text: one topic per line, "Subject: Topic — description".
// The description (what the topic covers) is optional and is saved as the
// topic's notes, which the AI tutor and the class planner also use.
// Accepted separators before the description: " — ", " – ", " - ", " | "
// (with spaces, so "Coding-Decoding" stays one topic name). CSV / tab lines
// "Subject,Topic,Description" work too; a header row is skipped.

const DESC_SPLIT = /\s+[—–|]\s+|\s+-\s+/;

function csvCells(line) {
  const cells = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { cells.push(cur.trim()); cur = ''; } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** One line → { subject, name, description } or null if it is not a topic line. */
export function parseSyllabusLine(raw) {
  const line = String(raw || '').replace(/^\s*(?:[-*•▪◦]|\d{1,3}[.)])\s+/, '').trim();
  if (!line || line.startsWith('#')) return null;
  if (!line.includes(':') && (line.includes('\t') || (line.includes(',') && !/[-–|]/.test(line.split(',')[0])))) {
    const [subject, name, ...rest] = csvCells(line);
    if (!subject || !name || /^subject$/i.test(subject)) return null;
    return { subject, name, description: rest.join(', ').trim() || null };
  }
  const m = line.match(/^(.+?)\s*[:\-–|]\s*(.+)$/);
  if (!m) return null;
  const [name, ...desc] = m[2].split(DESC_SPLIT);
  return { subject: m[1].trim(), name: name.trim(), description: desc.join(' - ').trim() || null };
}

/** Text → topics. strict: a line that cannot be read is an error (the syllabus box); otherwise it is skipped. */
export function parseSyllabusText(text, { strict = true } = {}) {
  const out = [];
  for (const l of String(text || '').split(/\r?\n/)) {
    if (!l.trim()) continue;
    const t = parseSyllabusLine(l);
    if (t) out.push(t);
    else if (strict && !/^\s*#/.test(l) && !/^\s*subject\s*[,\t]/i.test(l)) {
      throw bad(`Write each new topic as "Subject: Topic" (optionally " — what it covers"). Could not read "${l.trim()}"`);
    }
  }
  return out;
}

/** Topics → the text the syllabus box shows. */
export function syllabusLines(topics) {
  return topics.map((t) => `${t.subject}: ${t.name}${t.description ? ` — ${t.description}` : ''}`).join('\n');
}
