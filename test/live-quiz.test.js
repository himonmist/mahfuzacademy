'use strict';
/** The Day 1–9 quiz: added once from content/quizzes, closed until the trainer opens it, one attempt, multiple-select scoring. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register, adminLogin } = require('./helpers');
const db = require('../src/db');
const util = require('../src/util');
const qe = require('../src/quiz-engine');
const quizSeed = require('../src/quiz-seed');
const DATA = require('../content/quizzes/ai-driven-freelancers-day1-9.json');

let admin;
let course;
test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
  if (!(await db.one('SELECT id FROM courses WHERE slug = ?', DATA.course_slug))) {
    await db.run("INSERT INTO courses (title, slug, status) VALUES ('AI-Driven Freelancers', ?, 'published')", DATA.course_slug);
  }
  course = await db.one('SELECT * FROM courses WHERE slug = ?', DATA.course_slug);
});
test.after(() => stop());

let n = 0;
async function learner() {
  const c = new Client();
  const email = `live-${Date.now()}-${n++}@test.local`;
  await register(c, { email });
  const u = await db.one('SELECT id FROM users WHERE email = ?', email);
  await db.run("INSERT INTO enrollments (user_id, course_id, status, source, expires_at) VALUES (?,?,'active','admin',?)", u.id, course.id, util.addDays(util.today(), 60));
  return { c, uid: u.id };
}

test('engine: a multiple-select question scores only with exactly the correct options', () => {
  const layout = [{ q: 1, o: [2, 0, 1, 3] }, { q: 2, o: [1, 0] }];
  const byId = new Map([[1, { id: 1, correct: 0, correct_multi: '[0,1,3]', points: 1 }], [2, { id: 2, correct: 0, points: 1 }]]);
  // displayed positions 1,2,3 = original options 0,1,3
  assert.equal(qe.grade(layout, { 1: [1, 2, 3], 2: 1 }, byId).score, 2);
  assert.equal(qe.grade(layout, { 1: [1, 2], 2: 1 }, byId).score, 1, 'missing one correct option scores 0');
  assert.equal(qe.grade(layout, { 1: [0, 1, 2, 3], 2: 0 }, byId).score, 0, 'an extra wrong option scores 0');
  assert.deepEqual(qe.cleanAnswer(layout, 1, '3,1,1', true), [1, 3]);
  assert.deepEqual(qe.cleanAnswer(layout, 1, ['2', '0'], true), [0, 2]);
  assert.deepEqual(qe.cleanAnswer(layout, 1, '', true), []);
  assert.equal(qe.cleanAnswer(layout, 1, '1,9', true), null);
  assert.equal(qe.cleanAnswer(layout, 1, 'x', true), null);
});

test('the prepared Day 1–9 quiz matches the Excel files', () => {
  assert.equal(DATA.questions.length, 45);
  assert.equal(DATA.questions.reduce((s, q) => s + q.points, 0), 45);
  assert.equal(DATA.time_limit_min, 30);
  assert.equal(DATA.max_attempts, 1);
  assert.equal(DATA.is_open, 0);
  const multi = DATA.questions.filter((q) => q.correct_multi);
  assert.deepEqual(multi.map((q) => [q.no, q.correct_multi]), [[9, [0, 1, 2]], [14, [0, 1, 3]]]);
  for (const q of DATA.questions) assert.ok(q.correct < q.options.length && q.explanation, `question ${q.no}`);
  assert.ok(!DATA.questions.some((q) => q.options.includes('Not applicable')), 'True/False questions only offer True and False');
});

test('Day 1–9 quiz: added once and closed; learners see the rules but cannot start until the trainer opens it', async () => {
  await quizSeed.sync({ one: db.one, tx: db.tx });
  await quizSeed.sync({ one: db.one, tx: db.tx });
  const quizzes = await db.all('SELECT * FROM quizzes WHERE course_id = ? AND title = ?', course.id, DATA.title);
  assert.equal(quizzes.length, 1, 'added only once');
  const quiz = quizzes[0];
  assert.equal(quiz.is_open, 0);
  assert.equal(quiz.max_attempts, 1);
  assert.equal(quiz.time_limit_min, 30);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quiz_questions WHERE quiz_id = ?', quiz.id)).n, 45);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quiz_questions WHERE quiz_id = ? AND correct_multi IS NOT NULL', quiz.id)).n, 2);

  const { c, uid } = await learner();
  let r = await c.get(`/learn/${course.id}?item=q${quiz.id}`);
  assert.equal(r.status, 200);
  assert.match(r.text, /This quiz is not open yet/);
  assert.match(r.text, /only once/);
  assert.match(r.text, /30 minutes/);
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.ok(!(await db.one('SELECT id FROM quiz_attempts WHERE user_id = ?', uid)), 'a closed quiz cannot start');

  // Admin page shows the switch; opening is logged
  r = await admin.get(`/admin/quizzes/${quiz.id}`);
  assert.match(r.text, /Open quiz now/);
  r = await admin.post(`/admin/quizzes/${quiz.id}/open`, { open: '1' });
  assert.equal(r.location, `/admin/quizzes/${quiz.id}`);
  assert.equal((await db.one('SELECT is_open FROM quizzes WHERE id = ?', quiz.id)).is_open, 1);
  assert.ok(await db.one("SELECT id FROM activities WHERE action = 'quiz_open'"));
  assert.match((await admin.get(`/admin/quizzes/${quiz.id}`)).text, /Close quiz/);

  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.match(r.location, /^\/quiz\/attempt\//);
  const token = r.location.split('/').pop();
  r = await c.get(r.location);
  assert.equal(r.status, 200);
  assert.equal((r.text.match(/type="checkbox"/g) || []).length, 4 + 4, 'the two multiple-select questions use checkboxes');
  assert.match(r.text, /Select all correct answers/);
  assert.ok(!/correct_multi|data-correct/.test(r.text));

  // Answer every question correctly; multiple-select via the autosave, the rest with the final form
  const a = await db.one('SELECT * FROM quiz_attempts WHERE token = ?', token);
  const qs = new Map((await db.all('SELECT * FROM quiz_questions WHERE quiz_id = ?', quiz.id)).map((q) => [q.id, q]));
  const form = {};
  for (const slot of JSON.parse(a.layout)) {
    const q = qs.get(slot.q);
    const multi = qe.multiOf(q);
    if (multi) {
      r = await c.postJson(`/quiz/attempt/${token}/answer`, { q: slot.q, a: multi.map((i) => slot.o.indexOf(i)).join(',') });
      assert.equal(r.status, 200);
    } else form[`q${slot.q}`] = String(slot.o.indexOf(q.correct));
  }
  r = await c.post(`/quiz/attempt/${token}/submit`, form);
  assert.match(r.location, /^\/quiz\/result\//);
  const done = await db.one('SELECT * FROM quiz_attempts WHERE token = ?', token);
  assert.equal(done.score, 45);
  assert.equal(done.pct, 100);
  r = await c.get(r.location);
  assert.match(r.text, /100%/);
  assert.match(r.text, /Multiple answers/);

  // Only one attempt
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.equal((await db.one("SELECT COUNT(*) AS n FROM quiz_attempts WHERE user_id = ? AND quiz_id = ?", uid, quiz.id)).n, 1);
  assert.match((await c.get(`/learn/${course.id}?item=q${quiz.id}`)).text, /used all attempts/);

  // Closing stops new starts
  await admin.post(`/admin/quizzes/${quiz.id}/open`, { open: '0' });
  assert.equal((await db.one('SELECT is_open FROM quizzes WHERE id = ?', quiz.id)).is_open, 0);
  const other = await learner();
  await other.c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.ok(!(await db.one('SELECT id FROM quiz_attempts WHERE user_id = ?', other.uid)));
});

test('saving quiz settings keeps the open switch; bulk import marks several * as multiple answers', async () => {
  const quiz = await db.one('SELECT * FROM quizzes WHERE course_id = ? AND title = ?', course.id, DATA.title);
  await admin.post(`/admin/quizzes/${quiz.id}`, { title: quiz.title, time_limit_min: '30', pass_pct: '60', max_attempts: '1', max_violations: '3', show_answers: 'after_submit', published: 'on', is_open: 'on' });
  assert.equal((await db.one('SELECT is_open FROM quizzes WHERE id = ?', quiz.id)).is_open, 1);
  const r = await admin.post(`/admin/quizzes/${quiz.id}/import`, { bulk: 'Pick the AI tools\n*A) ChatGPT\nB) A stapler\n*C) Claude\n' });
  assert.match(r.location, /#questions$/);
  const q = await db.one("SELECT * FROM quiz_questions WHERE quiz_id = ? AND question = 'Pick the AI tools'", quiz.id);
  assert.equal(q.correct_multi, '[0,2]');
});

test('the course admin page shows the exam with its open switch near the top', async () => {
  const quiz = await db.one('SELECT * FROM quizzes WHERE course_id = ? AND title = ?', course.id, DATA.title);
  await db.run('UPDATE quizzes SET is_open = 0 WHERE id = ?', quiz.id);
  const r = await admin.get(`/admin/courses/${course.id}`);
  const i = r.text.indexOf('Exams & quizzes');
  assert.ok(i > 0 && i < r.text.indexOf('Curriculum</h2>'));
  assert.match(r.text.slice(i, i + 3000), /Open quiz now/);
  const back = await admin.post(`/admin/quizzes/${quiz.id}/open`, { open: '1', back: 'course' });
  assert.equal(back.location, `/admin/courses/${course.id}`);
  await db.run('UPDATE quizzes SET is_open = 0 WHERE id = ?', quiz.id);
});

test('learners find the exam at the top of My learning and of the course page', async () => {
  const quiz = await db.one('SELECT * FROM quizzes WHERE course_id = ? AND title = ?', course.id, DATA.title);
  const { c } = await learner();
  let r = await c.get('/me');
  assert.ok(r.text.includes(`?item=q${quiz.id}`) && r.text.includes('Opens when your trainer starts it'));
  r = await c.get(`/learn/${course.id}`);
  assert.ok(r.text.includes(`?item=q${quiz.id}`));
  await db.run('UPDATE quizzes SET is_open = 1 WHERE id = ?', quiz.id);
  assert.match((await c.get('/me')).text, /Take quiz/);
  await db.run('UPDATE quizzes SET is_open = 0 WHERE id = ?', quiz.id);
});
