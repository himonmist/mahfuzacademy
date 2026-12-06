'use strict';
/** Importing a full curriculum (classes, lesson notes, trainer guides, assignments, quizzes) from a Word guide. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register, adminLogin } = require('./helpers');
const { makeDocx, guideBlocks } = require('./docx');
const importer = require('../src/curriculum-import');
const db = require('../src/db');

let admin;
test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
});
test.after(() => stop());

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
async function newCourse(title) {
  const r = await admin.post('/admin/courses', { title, delivery_mode: 'physical', status: 'published', cert_rule: 'completion' });
  return Number(r.location.split('/').pop());
}
const upload = async (cid, buffer, fields = {}) => admin.postMultipart(`/admin/courses/${cid}/import`, fields, { file: { buffer, filename: 'guide.docx', type: DOCX } });

test('parser: classes, lesson vs trainer content, assignment and quiz with answer key', async () => {
  const { value } = await require('mammoth').convertToHtml({ buffer: await makeDocx(guideBlocks(2)) });
  const p = importer.parseCurriculumHtml(value);
  assert.equal(p.classes.length, 2);
  const c = p.classes[0];
  assert.equal(c.no, 1);
  assert.equal(c.title, 'Topic 1');
  assert.match(c.meta, /Week 1 \| 5 hours/);
  assert.equal(c.hours, 5);
  assert.match(c.lessonHtml, /Learning objectives/);
  assert.match(c.lessonHtml, /Concept text for class 1/);
  assert.doesNotMatch(c.lessonHtml, /Secret trainer icebreaker/, 'session flow is trainer-only');
  assert.doesNotMatch(c.lessonHtml, /Differentiation/);
  assert.match(c.trainerHtml, /Secret trainer icebreaker/);
  assert.match(c.trainerHtml, /Differentiation/);
  assert.equal(c.assignment, 'Write a one-page plan for class 1.');
  assert.equal(c.quiz.length, 2);
  assert.deepEqual(c.quiz[0], { question: 'Which is correct?', options: ['Wrong', 'Right', 'Wrong too', 'Also wrong'], correct: 1, explanation: 'Because B is right.' });
  assert.equal(c.quiz[1].correct, 0);
  assert.match(p.programHtml, /Program at a glance/);
  assert.match(p.programHtml, /Sources/);
  assert.doesNotMatch(p.programHtml, /Table of contents/);
});

test('admin imports 44 classes with no dates; they stay closed until opened', async () => {
  const cid = await newCourse('AI-Driven Freelancers Import');
  const r = await upload(cid, await makeDocx(guideBlocks(44)));
  assert.equal(r.status, 302);
  const flash = (await admin.follow(r)).text;
  assert.match(flash, /Imported 44 classes/);
  const mods = await db.all('SELECT * FROM modules WHERE course_id = ? ORDER BY position', cid);
  assert.equal(mods.length, 44);
  assert.deepEqual(mods.map((m) => m.day_no), Array.from({ length: 44 }, (_, i) => i + 1));
  assert.equal(mods[0].title, 'Class 1: Topic 1');
  assert.ok(mods.every((m) => m.release_at === null && m.is_open === 0), 'no dates, closed');
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quizzes WHERE course_id = ?', cid)).n, 44);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quiz_questions q JOIN quizzes z ON z.id = q.quiz_id WHERE z.course_id = ?', cid)).n, 88);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM assignments WHERE course_id = ? AND due_at IS NULL', cid)).n, 44);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM items WHERE course_id = ? AND published = 0', cid)).n, 45, '44 trainer guides + program guide');
  const page = await admin.get(`/admin/courses/${cid}`);
  assert.ok(page.text.includes('Class 44: Topic 44'));

  // a learner sees closed classes and cannot open trainer guides
  const learner = new Client();
  const email = `imp-${Date.now()}@test.local`;
  await register(learner, { email });
  const u = await db.one('SELECT id FROM users WHERE email = ?', email);
  await db.run("INSERT INTO enrollments (user_id, course_id, status, source) VALUES (?,?,'active','admin')", u.id, cid);
  const guide = await db.one("SELECT id FROM items WHERE course_id = ? AND published = 0 LIMIT 1", cid);
  const lesson = await db.one("SELECT id FROM items WHERE course_id = ? AND published = 1 AND module_id = ?", cid, mods[0].id);
  await db.run('UPDATE modules SET is_open = 1 WHERE id = ?', mods[0].id);
  let l = await learner.get(`/learn/${cid}?item=i${lesson.id}`);
  assert.equal(l.status, 200);
  assert.ok(l.text.includes('Concept text for class 1'), 'lesson notes shown');
  assert.ok(!l.text.includes('trainer guide'), 'trainer guides are not listed for learners');
  l = await learner.get(`/learn/${cid}?item=i${guide.id}`);
  assert.ok(!l.text.includes('Secret trainer icebreaker'));
});

test('re-import skips existing classes, or replaces them on request', async () => {
  const cid = await newCourse('Reimport Course');
  await upload(cid, await makeDocx(guideBlocks(3)));
  await db.run("UPDATE modules SET release_at = '2027-01-05', is_open = 1 WHERE course_id = ? AND day_no = 1", cid);
  let r = await upload(cid, await makeDocx(guideBlocks(5)));
  assert.match((await admin.follow(r)).text, /2 new, 3 skipped/);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM modules WHERE course_id = ?', cid)).n, 5);
  assert.equal((await db.one('SELECT release_at FROM modules WHERE course_id = ? AND day_no = 1', cid)).release_at, '2027-01-05', 'admin dates kept');
  r = await upload(cid, await makeDocx(guideBlocks(2, { prefix: 'Updated' })), { mode: 'replace' });
  assert.match((await admin.follow(r)).text, /2 replaced/);
  assert.equal((await db.one('SELECT title FROM modules WHERE course_id = ? AND day_no = 2', cid)).title, 'Class 2: Updated 2');
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM modules WHERE course_id = ?', cid)).n, 5);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quizzes WHERE course_id = ?', cid)).n, 5, 'old quizzes of replaced classes removed');
});

test('rejects non-Word files and documents without classes; learners cannot import', async () => {
  const cid = await newCourse('Reject Course');
  let r = await upload(cid, Buffer.from('%PDF-1.4 fake'));
  assert.match((await admin.follow(r)).text, /Word \(\.docx\)/);
  r = await upload(cid, await makeDocx([['h1', 'Hello'], ['p', 'No classes here']]));
  assert.match((await admin.follow(r)).text, /No classes found/);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM modules WHERE course_id = ?', cid)).n, 0);
  const learner = new Client();
  await register(learner, { email: `imp2-${Date.now()}@test.local` });
  await learner.postMultipart(`/admin/courses/${cid}/import`, {}, { file: { buffer: await makeDocx(guideBlocks(1)), filename: 'g.docx', type: DOCX } });
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM modules WHERE course_id = ?', cid)).n, 0);
});

test('three imports at the same time (double-click / retry) create each class once', async () => {
  const cid = await newCourse('Concurrent Import Course');
  const buf = await makeDocx(guideBlocks(6));
  const results = await Promise.all([upload(cid, buf), upload(cid, buf), upload(cid, buf)]);
  results.forEach((r) => assert.equal(r.status, 302));
  const mods = await db.all('SELECT day_no FROM modules WHERE course_id = ? ORDER BY day_no', cid);
  assert.deepEqual(mods.map((m) => m.day_no), [1, 2, 3, 4, 5, 6]);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quizzes WHERE course_id = ?', cid)).n, 6);
});

test('"Remove duplicates" keeps one copy per class (the one learners used) and clears leftovers', async () => {
  const cid = await newCourse('Duplicated Course');
  const parsed = importer.parseCurriculumHtml((await require('mammoth').convertToHtml({ buffer: await makeDocx(guideBlocks(4)) })).value);
  // what happened in production: the same import committed three times
  await importer.importCurriculum(cid, parsed);
  for (let i = 0; i < 2; i++) {
    const tmp = await newCourse(`Tmp ${i}`);
    await importer.importCurriculum(tmp, parsed);
    for (const tbl of ['modules', 'items', 'quizzes', 'assignments']) await db.run(`UPDATE ${tbl} SET course_id = ? WHERE course_id = ?`, cid, tmp);
  }
  // a copy of class 2 that a learner already used must survive
  const copies = await db.all("SELECT id FROM modules WHERE course_id = ? AND day_no = 2 ORDER BY id", cid);
  assert.equal(copies.length, 3);
  const learner = new Client();
  const email = `dup-${Date.now()}@test.local`;
  await register(learner, { email });
  const u = await db.one('SELECT id FROM users WHERE email = ?', email);
  const used = copies[1].id;
  const item = await db.insert("INSERT INTO items (course_id, module_id, title, kind, body) VALUES (?,?,'Used lesson','text','x')", cid, used);
  await db.run('INSERT INTO item_progress (user_id, item_id) VALUES (?,?)', u.id, item);
  // leftovers of a manually deleted class (quiz/assignment without module)
  await db.run("INSERT INTO quizzes (course_id, module_id, title) VALUES (?, NULL, 'Class 9 quiz')", cid);
  await db.run("INSERT INTO assignments (course_id, module_id, title) VALUES (?, NULL, 'Class 9 assignment')", cid);
  await db.run("INSERT INTO quizzes (course_id, module_id, title, is_final) VALUES (?, NULL, 'Final exam', 1)", cid);

  let page = await admin.get(`/admin/courses/${cid}`);
  assert.match(page.text, /8 duplicate classes/);
  assert.match(page.text, /2 leftover/);
  const r = await admin.post(`/admin/courses/${cid}/dedupe`);
  assert.match((await admin.follow(r)).text, /Removed 8 duplicate classes/);
  const mods = await db.all('SELECT id, day_no FROM modules WHERE course_id = ? ORDER BY day_no', cid);
  assert.deepEqual(mods.map((m) => m.day_no), [1, 2, 3, 4]);
  assert.ok(mods.some((m) => m.id === used), 'the copy with learner progress is kept');
  const qs = await db.all('SELECT title, module_id FROM quizzes WHERE course_id = ? ORDER BY title', cid);
  assert.equal(qs.filter((q) => q.module_id).length, 4, 'one quiz per class');
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM assignments WHERE course_id = ?', cid)).n, 4);
  assert.equal((await db.one("SELECT COUNT(*) AS n FROM items WHERE course_id = ? AND title LIKE 'Class % lesson notes'", cid)).n, 4);
  assert.ok(qs.some((q) => q.title === 'Final exam'), 'course-level final exam untouched');
  assert.ok(!qs.some((q) => q.title === 'Class 9 quiz'));
  assert.equal((await db.one("SELECT COUNT(*) AS n FROM assignments WHERE course_id = ? AND module_id IS NULL", cid)).n, 0);
  page = await admin.get(`/admin/courses/${cid}`);
  assert.doesNotMatch(page.text, /duplicate class/);
});

test('deleting a module also deletes its quiz and assignment', async () => {
  const cid = await newCourse('Delete Module Course');
  await upload(cid, await makeDocx(guideBlocks(2)));
  const m = await db.one('SELECT id FROM modules WHERE course_id = ? AND day_no = 1', cid);
  await admin.post(`/admin/modules/${m.id}/delete`);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quizzes WHERE course_id = ?', cid)).n, 1);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM assignments WHERE course_id = ?', cid)).n, 1);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quizzes WHERE course_id = ? AND module_id IS NULL', cid)).n, 0);
});

test('import and clean-up use a handful of database statements (no per-row round trips that time out behind nginx)', async () => {
  const cid = await newCourse('Round Trip Course');
  const parsed = importer.parseCurriculumHtml((await require('mammoth').convertToHtml({ buffer: await makeDocx(guideBlocks(44)) })).value);
  const realTx = db.tx;
  let statements = 0;
  db.tx = (fn) => realTx((t) => {
    const counted = {};
    for (const k of ['one', 'all', 'run', 'insert']) counted[k] = (...a) => { statements++; return t[k](...a); };
    return fn(counted);
  });
  try {
    const r = await importer.importCurriculum(cid, parsed);
    assert.equal(r.created, 44);
    assert.ok(statements <= 12, `import used ${statements} statements`);
    statements = 0;
    await importer.importCurriculum(cid, parsed, { mode: 'replace' });
    assert.ok(statements <= 16, `replace used ${statements} statements`);
    statements = 0;
    await importer.removeDuplicates(cid);
    assert.ok(statements <= 12, `clean-up used ${statements} statements`);
  } finally {
    db.tx = realTx;
  }
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quiz_questions q JOIN quizzes z ON z.id = q.quiz_id WHERE z.course_id = ?', cid)).n, 88);
});
