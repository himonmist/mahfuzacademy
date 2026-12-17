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

// ---------------------------------------------------------------------------------- set-based SQL helpers
// Production talks to Neon over the internet, so every statement costs a network round trip. Imports and clean-ups
// therefore use a handful of multi-row statements instead of one statement per row (which hit the nginx timeout).
const marks = (n) => Array.from({ length: n }, () => '?').join(',');
/** Multi-row INSERT in chunks (Postgres allows 65535 parameters per statement). Returns RETURNING rows. */
async function bulkInsert(t, table, cols, rows, returning = '') {
  const out = [];
  const per = Math.max(1, Math.floor(20000 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES ${chunk.map(() => `(${marks(cols.length)})`).join(', ')}${returning ? ` RETURNING ${returning}` : ''}`;
    const r = await t.run(sql, ...chunk.flat());
    if (returning) out.push(...r.rows);
  }
  return out;
}
/** Thrown instead of deleting anything that learners have submitted work in. */
class LearnerWorkError extends Error {
  constructor(message) { super(message); this.code = 'LEARNER_WORK'; }
}
/** Quiz attempts + assignment submissions (graded learner work) per module id, in two queries. */
async function workByModule(t, ids) {
  const n = new Map(ids.map((id) => [id, 0]));
  if (!ids.length) return n;
  const ph = marks(ids.length);
  const add = (rows) => rows.forEach((r) => n.set(Number(r.module_id), (n.get(Number(r.module_id)) || 0) + Number(r.n)));
  add(await t.all(`SELECT q.module_id, COUNT(*) AS n FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.module_id IN (${ph}) GROUP BY q.module_id`, ...ids));
  add(await t.all(`SELECT x.module_id, COUNT(*) AS n FROM submissions s JOIN assignments x ON x.id = s.assignment_id WHERE x.module_id IN (${ph}) GROUP BY x.module_id`, ...ids));
  return n;
}
/**
 * Deletes modules with everything in them (items cascade; quizzes and assignments deleted explicitly). Returns file ids.
 * Refuses (LearnerWorkError) when any learner has a quiz attempt or an assignment submission in them.
 */
async function deleteModules(t, ids) {
  if (!ids.length) return [];
  const work = await workByModule(t, ids);
  const busy = ids.filter((id) => work.get(id) > 0);
  if (busy.length) throw new LearnerWorkError(`Learners have submitted ${busy.reduce((s, id) => s + work.get(id), 0)} quiz attempts / assignments in this class. It was not deleted: unpublish or close it instead.`);
  const files = await t.all(`SELECT file_id FROM items WHERE module_id IN (${marks(ids.length)}) AND file_id IS NOT NULL`, ...ids);
  await t.run(`DELETE FROM quizzes WHERE module_id IN (${marks(ids.length)})`, ...ids);
  await t.run(`DELETE FROM assignments WHERE module_id IN (${marks(ids.length)})`, ...ids);
  await t.run(`DELETE FROM modules WHERE id IN (${marks(ids.length)})`, ...ids);
  return files.map((f) => f.file_id);
}
const deleteModule = (t, id) => deleteModules(t, [id]);

/**
 * Creates modules, lesson notes, trainer guides, assignments and quizzes in about ten statements.
 * mode: 'skip' keeps classes whose day number already exists; 'replace' deletes and rebuilds them.
 */
async function importCurriculum(courseId, parsed, { mode = 'skip', openNow = false } = {}) {
  const { tx } = require('./db');
  const cid = Number(courseId);
  const files = [];
  const r = await tx(async (t) => {
    // One import per course at a time: a second (double-clicked / retried) import waits, then sees the first one's classes.
    await t.run('SELECT pg_advisory_xact_lock(?)', 9283000 + cid);
    const r = { created: 0, replaced: 0, skipped: 0, quizzes: 0, questions: 0, assignments: 0 };
    const existing = await t.all('SELECT id, day_no FROM modules WHERE course_id = ? AND day_no IS NOT NULL', cid);
    const byDay = new Map();
    for (const m of existing) { if (!byDay.has(m.day_no)) byDay.set(m.day_no, []); byDay.get(m.day_no).push(m.id); }
    const seen = new Set();
    const todo = [];
    const replaceIds = [];
    // Never rebuild a class that learners have already submitted quizzes or assignments in: that would delete their work.
    const work = mode === 'replace' ? await workByModule(t, existing.map((m) => m.id)) : new Map();
    r.protected = 0;
    for (const c of parsed.classes) {
      if (seen.has(c.no)) continue;
      seen.add(c.no);
      const old = byDay.get(c.no);
      if (old && mode !== 'replace') { r.skipped++; continue; }
      if (old && old.some((id) => work.get(id) > 0)) { r.skipped++; r.protected++; continue; }
      if (old) { replaceIds.push(...old); r.replaced++; } else r.created++;
      todo.push(c);
    }
    files.push(...(await deleteModules(t, replaceIds)));
    if (!todo.length) return r;

    const mods = await bulkInsert(t, 'modules', ['course_id', 'title', 'description', 'day_no', 'release_at', 'is_open', 'position'],
      todo.map((c) => [cid, `Class ${c.no}: ${c.title}`.slice(0, 200), c.meta || null, c.no, null, openNow ? 1 : 0, c.no]), 'id, day_no');
    const mid = new Map(mods.map((m) => [Number(m.day_no), Number(m.id)]));
    const firstNo = parsed.classes[0].no;

    const items = [];
    const assignments = [];
    const quizzes = [];
    for (const c of todo) {
      const m = mid.get(c.no);
      let pos = 0;
      if (c.no === firstNo && parsed.programHtml) items.push([cid, m, 'Trainer guide: program design (admins only)', 'text', parsed.programHtml, readMin(parsed.programHtml), 0, 0, pos++]);
      if (c.lessonHtml) items.push([cid, m, `Class ${c.no} lesson notes`, 'text', c.lessonHtml, readMin(c.lessonHtml), 1, 1, pos++]);
      if (c.trainerHtml) items.push([cid, m, `Class ${c.no} trainer guide (admins only)`, 'text', c.trainerHtml, readMin(c.trainerHtml), 0, 0, pos++]);
      if (c.assignment) assignments.push([cid, m, `Class ${c.no} assignment`, c.assignment, 10, 5, null, 1, c.no]);
      const good = c.quiz.filter((q) => q.correct >= 0 && q.correct < q.options.length);
      if (good.length) quizzes.push({ m, good, row: [cid, m, `Class ${c.no} quiz`, 0, 1, Math.max(5, good.length), 60, 3, 3, 'after_submit', c.no] });
    }
    await bulkInsert(t, 'items', ['course_id', 'module_id', 'title', 'kind', 'body', 'duration_min', 'required', 'published', 'position'], items);
    await bulkInsert(t, 'assignments', ['course_id', 'module_id', 'title', 'instructions', 'max_marks', 'pass_marks', 'due_at', 'required', 'position'], assignments);
    const qrows = await bulkInsert(t, 'quizzes', ['course_id', 'module_id', 'title', 'is_final', 'required', 'time_limit_min', 'pass_pct', 'max_attempts', 'max_violations', 'show_answers', 'position'],
      quizzes.map((q) => q.row), 'id, module_id');
    const qid = new Map(qrows.map((q) => [Number(q.module_id), Number(q.id)]));
    const questions = quizzes.flatMap((q) => q.good.map((x, k) => [qid.get(q.m), x.question.slice(0, 1000), JSON.stringify(x.options.map((o) => o.slice(0, 500))), x.correct, x.explanation || null, k]));
    await bulkInsert(t, 'quiz_questions', ['quiz_id', 'question', 'options', 'correct', 'explanation', 'position'], questions);
    r.assignments = assignments.length;
    r.quizzes = quizzes.length;
    r.questions = questions.length;
    return r;
  });
  for (const f of files) await storage.deleteFile(f);
  return r;
}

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

/** Learner activity (attempts + submissions + completed materials) per module id, in three queries. */
async function activityByModule(t, ids) {
  const n = new Map(ids.map((id) => [id, 0]));
  if (!ids.length) return n;
  const ph = marks(ids.length);
  const add = (rows) => rows.forEach((r) => n.set(Number(r.module_id), (n.get(Number(r.module_id)) || 0) + Number(r.n)));
  add(await t.all(`SELECT q.module_id, COUNT(*) AS n FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.module_id IN (${ph}) GROUP BY q.module_id`, ...ids));
  add(await t.all(`SELECT x.module_id, COUNT(*) AS n FROM submissions s JOIN assignments x ON x.id = s.assignment_id WHERE x.module_id IN (${ph}) GROUP BY x.module_id`, ...ids));
  add(await t.all(`SELECT i.module_id, COUNT(*) AS n FROM item_progress p JOIN items i ON i.id = p.item_id WHERE i.module_id IN (${ph}) GROUP BY i.module_id`, ...ids));
  return n;
}

/**
 * Keeps one module per (class number, title): the one learners have used, otherwise the first one created.
 * Also removes unused "Class N quiz/assignment" leftovers of deleted modules. About ten statements in total.
 */
async function removeDuplicates(courseId) {
  const { tx } = require('./db');
  const files = [];
  const r = await tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(?)', 9283000 + Number(courseId));
    const groups = await findDuplicates(courseId, t);
    const ids = groups.flat().map((m) => m.id);
    const act = await activityByModule(t, ids);
    const work = await workByModule(t, ids);
    const drop = [];
    const pairs = [];
    let kept = 0;
    for (const g of groups) {
      const sorted = [...g].sort((a, b) => act.get(b.id) - act.get(a.id) || a.id - b.id);
      for (const m of sorted.slice(1)) {
        // a copy that holds learner quiz attempts or submissions is never deleted
        if (work.get(m.id) > 0) { kept++; continue; }
        drop.push(m.id);
        pairs.push([m.id, sorted[0].id]);
      }
    }
    if (pairs.length) {
      // completed materials in a dropped copy count for the same material (same title) in the copy that stays
      await t.run(`INSERT INTO item_progress (user_id, item_id, completed_at)
        SELECT DISTINCT ON (p.user_id, k.id) p.user_id, k.id, p.completed_at
        FROM (VALUES ${pairs.map(() => '(?::int, ?::int)').join(', ')}) m(dm, km)
        JOIN items d ON d.module_id = m.dm JOIN item_progress p ON p.item_id = d.id
        JOIN items k ON k.module_id = m.km AND lower(trim(k.title)) = lower(trim(d.title))
        ORDER BY p.user_id, k.id, p.completed_at
        ON CONFLICT (user_id, item_id) DO NOTHING`, ...pairs.flat());
    }
    files.push(...(await deleteModules(t, drop)));
    const o = await findOrphans(courseId, t);
    if (o.quizzes.length) await t.run(`DELETE FROM quizzes WHERE id IN (${marks(o.quizzes.length)})`, ...o.quizzes);
    if (o.assignments.length) await t.run(`DELETE FROM assignments WHERE id IN (${marks(o.assignments.length)})`, ...o.assignments);
    return { modules: drop.length, kept, quizzes: o.quizzes.length, assignments: o.assignments.length };
  });
  for (const f of files) await storage.deleteFile(f);
  return r;
}

module.exports = { parseCurriculumHtml, parseDocx, parseQuiz, importCurriculum, deleteModule, findDuplicates, findOrphans, removeDuplicates, workByModule, LearnerWorkError };
