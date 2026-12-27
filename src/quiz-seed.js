'use strict';
/**
 * Adds the prepared quizzes in content/quizzes/*.json once each (key stored in settings).
 * A quiz is created CLOSED: the trainer opens it from the admin panel when the class is ready.
 * Editing or deleting the quiz in the admin panel afterwards is never undone by this.
 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'content', 'quizzes');

async function sync({ one, tx }) {
  if (!fs.existsSync(DIR)) return [];
  const made = [];
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
    const q = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    const flag = `quiz_seed_${q.key}`;
    if (await one('SELECT 1 AS x FROM settings WHERE key = ?', flag)) continue;
    const course = await one('SELECT id FROM courses WHERE slug = ?', q.course_slug);
    if (!course) continue;
    await tx(async (t) => {
      // One boot at a time: a second process waits here, then sees the flag.
      await t.run('SELECT pg_advisory_xact_lock(?)', 9184000);
      if (await t.one('SELECT 1 AS x FROM settings WHERE key = ?', flag)) return;
      if (!(await t.one('SELECT id FROM quizzes WHERE course_id = ? AND title = ?', course.id, q.title))) {
        const r = await t.one(`INSERT INTO quizzes (course_id, module_id, title, description, is_final, required, time_limit_min, pass_pct, max_attempts, max_violations, show_answers, published, is_open, position)
          VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING id`,
        course.id, q.title, q.description, q.is_final ? 1 : 0, q.required ? 1 : 0, q.time_limit_min, q.pass_pct, q.max_attempts, q.max_violations, q.show_answers, q.published ? 1 : 0, q.is_open ? 1 : 0);
        let pos = 0;
        for (const x of q.questions) {
          await t.run('INSERT INTO quiz_questions (quiz_id, question, options, correct, correct_multi, points, explanation, position) VALUES (?,?,?,?,?,?,?,?)',
            r.id, x.question, JSON.stringify(x.options), x.correct, x.correct_multi ? JSON.stringify(x.correct_multi) : null, x.points || 1, x.explanation || null, ++pos);
        }
        made.push({ id: r.id, title: q.title, questions: q.questions.length });
      }
      await t.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', flag, new Date().toISOString());
    });
  }
  return made;
}

module.exports = { sync, DIR };
