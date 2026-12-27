'use strict';
/**
 * Course access rules, curriculum assembly and progress.
 *  - A participant needs an active enrolment (free, paid, coupon or added by admin).
 *  - A module is visible when the admin opened it (is_open) and its release date has come (day-by-day drip).
 *  - When the access period ends the course becomes view-only (materials stay visible, no new quiz or
 *    assignment submissions) or fully locked, as the admin chooses per course.
 */
const util = require('./util');

function moduleOpen(m, today) {
  if (!m || !Number(m.is_open)) return false;
  return !m.release_at || String(m.release_at) <= today;
}

function enrollmentState(e, course, today) {
  if (!e || e.status === 'cancelled') return 'none';
  if (e.status === 'pending') return 'pending';
  if (e.expires_at && String(e.expires_at) < today) return course && course.after_end === 'locked' ? 'expired' : 'view_only';
  return 'active';
}

function expiryFor(course, fromDate) {
  const d = Number(course && course.access_days);
  return d > 0 ? util.addDays(fromDate, d) : null;
}

function passedSubmission(a, s) {
  if (!s) return false;
  if (!Number(a.pass_marks)) return s.status === 'submitted' || s.status === 'graded';
  return s.status === 'graded' && Number(s.marks) >= Number(a.pass_marks);
}

function computeProgress({ items, quizzes, assignments, doneItems, passedQuizzes, submissions }) {
  let total = 0;
  let completed = 0;
  for (const i of items) if (Number(i.required)) { total++; if (doneItems.has(i.id)) completed++; }
  for (const q of quizzes) if (Number(q.required)) { total++; if (passedQuizzes.has(q.id)) completed++; }
  for (const a of assignments) if (Number(a.required)) { total++; if (passedSubmission(a, submissions.get(a.id))) completed++; }
  return { total, completed, pct: total ? Math.floor((completed / total) * 100) : 0 };
}

function certEligible(course, { pct, finalPassed, attendancePct = null }) {
  const done = pct >= Math.max(1, Number(course.completion_pct) || 100);
  const hasClasses = Number(course.total_classes) > 0;
  const minAtt = Number(course.attendance_min_pct) || 0;
  if (course.cert_rule === 'attendance') return hasClasses && (attendancePct ?? 0) >= Math.max(1, minAtt || 100);
  if (hasClasses && minAtt > 0 && (attendancePct ?? 0) < minAtt) return false;
  switch (course.cert_rule) {
    case 'completion': return done;
    case 'final_quiz': return Boolean(finalPassed);
    case 'both': return done && Boolean(finalPassed);
    default: return false;
  }
}

// ---------------------------------------------------------------- database helpers
const db = () => require('./db');

async function enrollmentFor(userId, courseId) {
  if (!userId) return null;
  return db().one('SELECT * FROM enrollments WHERE user_id = ? AND course_id = ?', userId, courseId);
}

/**
 * Who may open a course and how: { course, state, enrollment, preview, canInteract }.
 * state: none | pending | active | view_only | expired.  Admins get a read-only preview.
 */
async function courseAccess({ user, admin }, courseId, today = util.today()) {
  const course = await db().one('SELECT * FROM courses WHERE id = ?', courseId);
  if (!course) return { error: 'Course not found.' };
  if (admin && !user) return { course, state: 'active', preview: true, canInteract: false };
  if (!user) return { course, state: 'none', login: true };
  if (course.status === 'draft') return { course, state: 'none', error: 'This course is not available.' };
  const enrollment = await enrollmentFor(user.id, course.id);
  const state = enrollmentState(enrollment, course, today);
  return { course, enrollment, state, preview: false, canInteract: state === 'active' };
}

/** Builds the curriculum with lock / done flags and the learner's progress. */
async function curriculum(courseId, { userId = null, preview = false, today = util.today() } = {}) {
  const { all } = db();
  const pub = preview ? '' : ' AND published = 1';
  const [modules, items, quizzes, assignments] = await Promise.all([
    all('SELECT * FROM modules WHERE course_id = ? ORDER BY position, id', courseId),
    all(`SELECT id, module_id, title, kind, duration_min, is_preview, required, published, position FROM items WHERE course_id = ?${pub} ORDER BY position, id`, courseId),
    all(`SELECT id, module_id, title, is_final, required, time_limit_min, pass_pct, max_attempts, published, is_open, position FROM quizzes WHERE course_id = ?${pub} ORDER BY position, id`, courseId),
    all(`SELECT id, module_id, title, max_marks, pass_marks, due_at, required, published, position FROM assignments WHERE course_id = ?${pub} ORDER BY position, id`, courseId),
  ]);
  const doneItems = new Set();
  const best = new Map();
  const attemptsUsed = new Map();
  const submissions = new Map();
  if (userId) {
    const [ip, qa, sb] = await Promise.all([
      all('SELECT p.item_id FROM item_progress p JOIN items i ON i.id = p.item_id WHERE p.user_id = ? AND i.course_id = ?', userId, courseId),
      all(`SELECT a.quiz_id, MAX(a.pct) AS best, MAX(a.passed) AS passed, COUNT(*) AS n FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id
            WHERE a.user_id = ? AND q.course_id = ? AND a.status <> 'voided' AND a.status <> 'in_progress' GROUP BY a.quiz_id`, userId, courseId),
      all('SELECT s.assignment_id, s.status, s.marks FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.user_id = ? AND a.course_id = ?', userId, courseId),
    ]);
    ip.forEach((r) => doneItems.add(r.item_id));
    qa.forEach((r) => { best.set(r.quiz_id, { pct: r.best, passed: Boolean(r.passed) }); attemptsUsed.set(r.quiz_id, r.n); });
    sb.forEach((r) => submissions.set(r.assignment_id, r));
  }
  const passedQuizzes = new Set([...best].filter(([, v]) => v.passed).map(([k]) => k));
  const openById = new Map(modules.map((m) => [m.id, preview || moduleOpen(m, today)]));
  const isOpen = (mid) => (mid ? openById.get(mid) !== false : true);

  const entry = (type, x) => {
    const base = { type, id: x.id, key: `${type[0]}${x.id}`, title: x.title, required: Boolean(Number(x.required)), module_id: x.module_id, locked: !isOpen(x.module_id), published: Boolean(Number(x.published)) };
    if (type === 'item') return { ...base, kind: x.kind, duration: x.duration_min, preview: Boolean(Number(x.is_preview)), done: doneItems.has(x.id) };
    if (type === 'quiz') { const b = best.get(x.id); return { ...base, isFinal: Boolean(Number(x.is_final)), best: b ? b.pct : null, done: Boolean(b && b.passed), attempted: Boolean(b), attempts: attemptsUsed.get(x.id) || 0, maxAttempts: x.max_attempts, timeLimit: x.time_limit_min, passPct: x.pass_pct, isOpen: x.is_open === undefined || x.is_open === null ? true : Boolean(Number(x.is_open)) }; }
    const s = submissions.get(x.id);
    return { ...base, maxMarks: x.max_marks, passMarks: x.pass_marks, due: x.due_at, submission: s || null, done: passedSubmission(x, s) };
  };
  const group = (mid) => [
    ...items.filter((i) => i.module_id === mid).map((i) => entry('item', i)),
    ...assignments.filter((a) => a.module_id === mid).map((a) => entry('assignment', a)),
    ...quizzes.filter((q) => q.module_id === mid).map((q) => entry('quiz', q)),
  ];
  const sections = modules.map((m) => ({ ...m, open: openById.get(m.id), entries: group(m.id) }));
  const loose = group(null);
  if (loose.length) sections.push({ id: null, title: 'Assessments & exams', description: 'Course-level quizzes and assignments', open: true, entries: loose });
  const flat = sections.flatMap((s) => s.entries);
  const progress = computeProgress({ items, quizzes, assignments, doneItems, passedQuizzes, submissions });
  const finals = quizzes.filter((q) => Number(q.is_final));
  const finalPassed = finals.length > 0 && finals.every((q) => passedQuizzes.has(q.id));
  return { sections, flat, progress, finalPassed, hasFinal: finals.length > 0, best, submissions };
}

/** Recomputes completion; marks the enrolment complete and issues the certificate when the rule is met. */
async function syncCompletion(userId, courseId) {
  const { one, run } = db();
  const course = await one('SELECT * FROM courses WHERE id = ?', courseId);
  const e = await enrollmentFor(userId, courseId);
  if (!course || !e || e.status !== 'active') return null;
  const c = await curriculum(courseId, { userId });
  const complete = c.progress.total > 0 && c.progress.pct >= (Number(course.completion_pct) || 100);
  if (complete && !e.completed_at) await run('UPDATE enrollments SET completed_at = now() WHERE id = ?', e.id);
  let cert = null;
  const attendancePct = await require('./attendance').pctFor(course, userId);
  if (certEligible(course, { pct: c.progress.pct, finalPassed: c.finalPassed, attendancePct })) {
    cert = await require('./certificates').issueCertificate(courseId, userId);
  }
  return { progress: c.progress, complete, finalPassed: c.finalPassed, attendancePct, cert };
}

module.exports = { moduleOpen, enrollmentState, expiryFor, computeProgress, certEligible, passedSubmission, enrollmentFor, courseAccess, curriculum, syncCompletion };
