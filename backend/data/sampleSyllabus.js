// A realistic sample syllabus for SSC CGL / CHSL (Tier 1), in teaching order,
// for trying out Batch → Syllabus & classes. One "Subject: Topic" per line,
// the same format the syllabus box accepts. Subjects use the same names as
// the shared SSC exam patterns.

export const SAMPLE_SYLLABUS = {
  name: 'SSC CGL / CHSL Tier 1 (sample)',
  subjects: {
    'Quantitative Aptitude': [
      'Number System', 'Simplification & BODMAS', 'Percentages', 'Profit, Loss & Discount', 'Ratio & Proportion',
      'Averages', 'Simple & Compound Interest', 'Time & Work', 'Time, Speed & Distance', 'Mensuration (2D & 3D)',
    ],
    'General Intelligence & Reasoning': [
      'Analogy', 'Classification (Odd One Out)', 'Number & Letter Series', 'Coding-Decoding', 'Blood Relations',
      'Direction & Distance', 'Syllogism', 'Venn Diagrams', 'Mirror & Water Images', 'Paper Folding & Cutting',
    ],
    'English Comprehension': [
      'Reading Comprehension', 'Cloze Test', 'Error Spotting', 'Sentence Improvement', 'Fill in the Blanks',
      'Synonyms & Antonyms', 'One Word Substitution', 'Idioms & Phrases', 'Active & Passive Voice', 'Direct & Indirect Speech',
    ],
    'General Awareness': [
      'Ancient & Medieval History', 'Modern History & Freedom Struggle', 'Indian Polity & Constitution', 'Indian & World Geography',
      'Indian Economy & Budget', 'Physics Basics', 'Chemistry Basics', 'Biology & Human Body', 'Static GK (Days, Books, Awards)', 'Current Affairs (last 6 months)',
    ],
  },
};

/**
 * The sample as text, one "Subject: Topic" per line. Subjects take turns
 * (Quant, Reasoning, English, GK, Quant, …) so a class plan made from it in
 * this order mixes subjects the way most centres teach.
 */
export function sampleSyllabusText() {
  const lists = Object.entries(SAMPLE_SYLLABUS.subjects);
  const longest = Math.max(...lists.map(([, t]) => t.length));
  const lines = [];
  for (let i = 0; i < longest; i += 1) {
    for (const [subject, topics] of lists) if (topics[i]) lines.push(`${subject}: ${topics[i]}`);
  }
  return lines.join('\n');
}
