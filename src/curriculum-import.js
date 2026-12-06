'use strict';
/**
 * Builds a course curriculum from a Word (.docx) course guide.
 *
 * Expected structure (headings as Word heading styles):
 *   Heading 1  "Part A - Program Design" ...           -> trainer-only "Program design" material (optional)
 *   Heading 2  "Class 12: Title"                       -> one module (day 12)
 *     first paragraph                                  -> module description (module, week, hours ...)
 *     Heading 3 sections                               -> learner lesson notes
 *     Heading 3 "Session flow ..."                     -> trainer guide (not visible to learners)
 *     Heading 3 "Assignment"                           -> assignment (text in the box; "Differentiation" goes to the trainer guide)
 *     Heading 3 "... quiz ..."                         -> quiz: "<b>1. Question</b>" + "A. option" paragraphs, answer-key table (Q | Answer | Why)
 *
 * No release dates are set; imported classes stay closed until the admin opens them or sets a date.
 */
const storage = require('./storage');

const strip = (html) => String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const oneLine = (html) => strip(html).replace(/\s+/g, ' ').trim();

/** Splits html at <hN> tags: [{ title, html }] (text before the first heading is returned as `lead`). */
function splitAt(html, level) {
  const re = new RegExp(`<h${level}[^>]*>([\\s\\S]*?)</h${level}>`, 'gi');
  const out = [];
  let m;
  let last = null;
  let lead = '';
  let pos = 0;
  while ((m = re.exec(html))) {
    if (last) last.html = html.slice(pos, m.index); else lead = html.slice(0, m.index);
    last = { title: oneLine(m[1]), html: '' };
    out.push(last);
    pos = re.lastIndex;
  }
  if (last) last.html = html.slice(pos); else lead = html;
  return { lead, sections: out };
}

/** "<p><strong>1. Q?</strong></p><p>A. x</p>..." + answer table -> [{ question, options, correct, explanation }] */
function parseQuiz(html) {
  const tableAt = html.search(/<table/i);
  const body = tableAt >= 0 ? html.slice(0, tableAt) : html;
  const key = tableAt >= 0 ? html.slice(tableAt) : '';
  const paras = [...body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => ({ raw: m[1], text: oneLine(m[1]) })).filter((p) => p.text);
  const qs = [];
  for (const p of paras) {
    const q = /^(\d{1,3})[.)]\s+(.+)$/.exec(p.text);
    const o = /^([A-F])[.)]\s+(.+)$/.exec(p.text);
    if (q && (/<strong>|<b>/i.test(p.raw) || !o)) qs.push({ no: Number(q[1]), question: q[2], options: [] });
    else if (o && qs.length) qs[qs.length - 1].options.push(o[2]);
  }
  const answers = new Map();
  for (const row of key.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => oneLine(c[1]));
    if (cells.length >= 2 && /^\d+$/.test(cells[0]) && /^[A-F]$/i.test(cells[1])) answers.set(Number(cells[0]), { letter: cells[1].toUpperCase(), why: cells[2] || '' });
  }
  return qs.filter((q) => q.options.length >= 2).map((q) => {
    const a = answers.get(q.no);
    const correct = a ? a.letter.charCodeAt(0) - 65 : -1;
    return { question: q.question, options: q.options, correct, explanation: a ? a.why : '' };
  });
}

/** Assignment box -> instructions text; trailing "Differentiation ..." paragraph -> trainer notes. */
function parseAssignment(html) {
  const tableEnd = html.search(/<\/table>/i);
  const box = tableEnd >= 0 ? html.slice(0, tableEnd) : html;
  const after = tableEnd >= 0 ? html.slice(tableEnd + 8) : '';
  const paras = [...box.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => oneLine(m[1])).filter(Boolean)
    .filter((t) => !/^submit (before|by)\b/i.test(t));
  return { instructions: paras.join('\n\n'), trainerHtml: after.trim() };
}

const isFlow = (t) => /^session flow/i.test(t);
const isQuiz = (t) => /\bquiz\b/i.test(t);
const isAssignment = (t) => /^assignments?\b/i.test(t);
const DIFF_RE = /<p[^>]*>\s*<strong>\s*Differentiation[\s\S]*?<\/p>/gi;

function parseClass(no, title, html) {
  const { lead, sections } = splitAt(html, 3);
  const meta = oneLine((/<p[^>]*>([\s\S]*?)<\/p>/i.exec(lead) || [])[1] || '');
  const lesson = [];
  const trainer = [];
  let assignment = null;
  let quiz = [];
  for (const s of sections) {
    if (isFlow(s.title)) trainer.push(`<h3>${s.title}</h3>${s.html}`);
    else if (isQuiz(s.title)) quiz = parseQuiz(s.html);
    else if (isAssignment(s.title)) {
      const a = parseAssignment(s.html);
      assignment = a.instructions || null;
      const diff = a.trainerHtml.match(DIFF_RE);
      if (diff) trainer.push(...diff);
      const rest = a.trainerHtml.replace(DIFF_RE, '').trim();
      if (rest) lesson.push(rest);
    } else {
      const diff = s.html.match(DIFF_RE);
      if (diff) trainer.push(...diff);
      lesson.push(`<h3>${s.title}</h3>${s.html.replace(DIFF_RE, '')}`);
    }
  }
  const hours = /(\d+(?:\.\d+)?)\s*hours?/i.exec(meta);
  return {
    no, title, meta,
    hours: hours ? Number(hours[1]) : null,
    lessonHtml: storage.sanitizeHtml(lesson.join('')),
    trainerHtml: trainer.length ? storage.sanitizeHtml(trainer.join('')) : '',
    assignment,
    quiz,
  };
}

/** Parses mammoth HTML of a course guide. */
function parseCurriculumHtml(html) {
  const src = String(html || '');
  const classes = [];
  const programParts = [];
  const { sections: parts } = splitAt(src, 1);
  const top = parts.length ? parts : [{ title: '', html: src }];
  for (const part of top) {
    const { sections } = splitAt(part.html, 2);
    const classSecs = sections.filter((s) => /^(class|day|session|lesson)\s+\d+\s*[:.\-–]/i.test(s.title));
    if (classSecs.length) {
      for (const s of classSecs) {
        const m = /^(?:class|day|session|lesson)\s+(\d+)\s*[:.\-–]\s*(.*)$/i.exec(s.title);
        classes.push(parseClass(Number(m[1]), m[2].trim() || s.title, s.html));
      }
    } else if (part.title && !/^(contents|table of contents)$/i.test(part.title)) {
      programParts.push(`<h2>${part.title}</h2>${part.html}`);
    }
  }
  classes.sort((a, b) => a.no - b.no);
  return { classes, programHtml: programParts.length ? storage.sanitizeHtml(programParts.join('')) : '' };
}

async function parseDocx(buffer) {
  const mammoth = require('mammoth');
  const { value } = await mammoth.convertToHtml({ buffer });
  return parseCurriculumHtml(value);
}

const readMin = (html) => Math.max(5, Math.min(120, Math.round(strip(html).split(/\s+/).length / 180)));

/**
 * Creates modules, lesson notes, trainer guides, assignments and quizzes.
 * mode: 'skip' keeps classes whose day number already exists; 'replace' deletes and rebuilds them.
 */
async function importCurriculum(courseId, parsed, { mode = 'skip', openNow = false } = {}) {
  const { tx } = require('./db');
  return tx(async (t) => {
    // One import per course at a time: a second (double-clicked / retried) import waits, then sees the first one's classes.
    await t.run('SELECT pg_advisory_xact_lock(?)', 9283000 + Number(courseId));
    const r = { created: 0, replaced: 0, skipped: 0, quizzes: 0, questions: 0, assignments: 0 };
    const existing = await t.all('SELECT id, day_no FROM modules WHERE course_id = ? AND day_no IS NOT NULL', courseId);
    const byDay = new Map(existing.map((m) => [m.day_no, m.id]));
    for (const c of parsed.classes) {
      const old = byDay.get(c.no);
      if (old && mode !== 'replace') { r.skipped++; continue; }
      if (old) {
        await deleteModule(t, old);
        r.replaced++;
      } else r.created++;
      const title = `Class ${c.no}: ${c.title}`.slice(0, 200);
      const mid = await t.insert('INSERT INTO modules (course_id, title, description, day_no, release_at, is_open, position) VALUES (?,?,?,?,NULL,?,?)',
        courseId, title, c.meta || null, c.no, openNow ? 1 : 0, c.no);
      let pos = 0;
      if (c.no === parsed.classes[0].no && parsed.programHtml) {
        await t.insert('INSERT INTO items (course_id, module_id, title, kind, body, duration_min, required, published, position) VALUES (?,?,?,?,?,?,0,0,?)',
          courseId, mid, 'Trainer guide: program design (admins only)', 'text', parsed.programHtml, readMin(parsed.programHtml), pos++);
      }
      if (c.lessonHtml) {
        await t.insert('INSERT INTO items (course_id, module_id, title, kind, body, duration_min, required, published, position) VALUES (?,?,?,?,?,?,1,1,?)',
          courseId, mid, `Class ${c.no} lesson notes`, 'text', c.lessonHtml, readMin(c.lessonHtml), pos++);
      }
      if (c.trainerHtml) {
        await t.insert('INSERT INTO items (course_id, module_id, title, kind, body, duration_min, required, published, position) VALUES (?,?,?,?,?,?,0,0,?)',
          courseId, mid, `Class ${c.no} trainer guide (admins only)`, 'text', c.trainerHtml, readMin(c.trainerHtml), pos++);
      }
      if (c.assignment) {
        await t.insert('INSERT INTO assignments (course_id, module_id, title, instructions, max_marks, pass_marks, due_at, required, position) VALUES (?,?,?,?,10,5,NULL,1,?)',
          courseId, mid, `Class ${c.no} assignment`, c.assignment, c.no);
        r.assignments++;
      }
      const good = c.quiz.filter((q) => q.correct >= 0 && q.correct < q.options.length);
      if (good.length) {
        const qid = await t.insert(`INSERT INTO quizzes (course_id, module_id, title, is_final, required, time_limit_min, pass_pct, max_attempts, max_violations, show_answers, position)
          VALUES (?,?,?,0,1,?,60,3,3,'after_submit',?)`, courseId, mid, `Class ${c.no} quiz`, Math.max(5, good.length), c.no);
        // one multi-row insert per quiz (far fewer round trips to the database)
        await t.run(`INSERT INTO quiz_questions (quiz_id, question, options, correct, explanation, position) VALUES ${good.map(() => '(?,?,?,?,?,?)').join(', ')}`,
          ...good.flatMap((q, k) => [qid, q.question.slice(0, 1000), JSON.stringify(q.options.map((o) => o.slice(0, 500))), q.correct, q.explanation || null, k]));
        r.quizzes++;
        r.questions += good.length;
      }
    }
    return r;
  });
}

/** Deletes a module with everything in it (items cascade; quizzes and assignments are deleted explicitly). Returns file ids to remove. */
async function deleteModule(t, moduleId) {
  const files = await t.all('SELECT file_id FROM items WHERE module_id = ? AND file_id IS NOT NULL', moduleId);
  await t.run('DELETE FROM quizzes WHERE module_id = ?', moduleId);
  await t.run('DELETE FROM assignments WHERE module_id = ?', moduleId);
  await t.run('DELETE FROM modules WHERE id = ?', moduleId);
  return files.map((f) => f.file_id);
}

const activity = (t, moduleId) => t.one(`SELECT
  (SELECT COUNT(*) FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.module_id = ?) +
  (SELECT COUNT(*) FROM submissions s JOIN assignments x ON x.id = s.assignment_id WHERE x.module_id = ?) +
  (SELECT COUNT(*) FROM item_progress p JOIN items i ON i.id = p.item_id WHERE i.module_id = ?) AS n`, moduleId, moduleId, moduleId).then((r) => Number(r.n));

/** Modules that repeat an earlier module's class number and title. */
async function findDuplicates(courseId, t = require('./db')) {
  const mods = await t.all('SELECT id, title, day_no FROM modules WHERE course_id = ? ORDER BY id', courseId);
  const groups = new Map();
  for (const m of mods) {
    const k = `${m.day_no ?? ''}|${m.title.trim().toLowerCase()}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** Quizzes / assignments named "Class N quiz/assignment" left without a module (from deleted modules) and never used. */
async function findOrphans(courseId, t = require('./db')) {
  const quizzes = await t.all(`SELECT q.id FROM quizzes q WHERE q.course_id = ? AND q.module_id IS NULL AND q.is_final = 0 AND q.title ~ '^Class [0-9]+ quiz$'
    AND NOT EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.quiz_id = q.id)`, courseId);
  const assignments = await t.all(`SELECT x.id FROM assignments x WHERE x.course_id = ? AND x.module_id IS NULL AND x.title ~ '^Class [0-9]+ assignment$'
    AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = x.id)`, courseId);
  return { quizzes: quizzes.map((x) => x.id), assignments: assignments.map((x) => x.id) };
}

/**
 * Keeps one module per (class number, title): the one learners have used, otherwise the first one created.
 * Also removes unused "Class N quiz/assignment" leftovers of deleted modules.
 */
async function removeDuplicates(courseId) {
  const { tx } = require('./db');
  const files = [];
  const r = await tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(?)', 9283000 + Number(courseId));
    let modules = 0;
    for (const g of await findDuplicates(courseId, t)) {
      const scored = [];
      for (const m of g) scored.push({ m, n: await activity(t, m.id) });
      scored.sort((a, b) => b.n - a.n || a.m.id - b.m.id);
      for (const { m } of scored.slice(1)) { files.push(...(await deleteModule(t, m.id))); modules++; }
    }
    const o = await findOrphans(courseId, t);
    for (const id of o.quizzes) await t.run('DELETE FROM quizzes WHERE id = ?', id);
    for (const id of o.assignments) await t.run('DELETE FROM assignments WHERE id = ?', id);
    return { modules, quizzes: o.quizzes.length, assignments: o.assignments.length };
  });
  for (const f of files) await storage.deleteFile(f);
  return r;
}

module.exports = { parseCurriculumHtml, parseDocx, parseQuiz, importCurriculum, deleteModule, findDuplicates, findOrphans, removeDuplicates };
