'use strict';
/** Day-by-day participant evaluation (content, quiz, assignment, attendance) and the leaderboard. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, adminLogin } = require('./helpers');
const db = require('../src/db');
const dayEval = require('../src/day-evaluation');
const { unzip } = require('../src/xlsx');

let admin; let cid; const U = {}; const M = {}; const Q = {}; const A = {}; const I = {};
test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
  cid = await db.insert("INSERT INTO courses (title, slug, status, total_classes) VALUES ('Eval Course', 'eval-course', 'published', 3)");
  for (const d of [1, 2, 3]) {
    M[d] = await db.insert('INSERT INTO modules (course_id, title, day_no, position, release_at) VALUES (?, ?, ?, ?, ?)', cid, `Class ${d}: Topic ${d}`, d, d, d === 3 ? '2999-01-01' : '2020-01-0' + d);
    I[d] = [];
    for (const k of [1, 2]) I[d].push(await db.insert("INSERT INTO items (course_id, module_id, title, kind, body, position) VALUES (?, ?, ?, 'text', 'x', ?)", cid, M[d], `Lesson ${d}.${k}`, k));
    await db.insert("INSERT INTO items (course_id, module_id, title, kind, body, position, published) VALUES (?, ?, 'Trainer guide', 'text', 'x', 9, 0)", cid, M[d]);
    Q[d] = await db.insert('INSERT INTO quizzes (course_id, module_id, title, position) VALUES (?, ?, ?, 1)', cid, M[d], `Class ${d} quiz`);
    A[d] = await db.insert('INSERT INTO assignments (course_id, module_id, title, max_marks, pass_marks, position) VALUES (?, ?, ?, 10, 5, 1)', cid, M[d], `Class ${d} assignment`);
    await db.run('INSERT INTO class_sessions (course_id, class_no, title) VALUES (?, ?, ?)', cid, d, `Class ${d}`);
  }
  for (const name of ['Asha', 'Babul', 'Chitra']) {
    U[name] = await db.insert("INSERT INTO users (name, email, phone, password_hash) VALUES (?, ?, ?, 'x')", name, `${name.toLowerCase()}@eval.test`, `0170000000${name.length}`);
    await db.run("INSERT INTO enrollments (user_id, course_id, status, source) VALUES (?, ?, 'active', 'admin')", U[name], cid);
  }
  const done = (u, item) => db.run('INSERT INTO item_progress (user_id, item_id) VALUES (?, ?)', u, item);
  const quiz = (u, q, pct) => db.run("INSERT INTO quiz_attempts (quiz_id, user_id, token, session_key, layout, status, deadline_at, submitted_at, pct, passed) VALUES (?, ?, ?, 'k', '[]', 'submitted', now(), now(), ?, ?)", q, u, `t${u}-${q}-${pct}`, pct, pct >= 60 ? 1 : 0);
  const submit = (u, a, marks) => db.run(`INSERT INTO submissions (assignment_id, user_id, text_answer, status, marks) VALUES (?, ?, 'answer', ?, ?)`, a, u, marks === null ? 'submitted' : 'graded', marks);
  const present = async (u, d, status = 'approved') => { const s = await db.one('SELECT id FROM class_sessions WHERE course_id = ? AND class_no = ?', cid, d); await db.run('INSERT INTO attendance (session_id, user_id, status) VALUES (?, ?, ?)', s.id, u, status); };
  // Day 1: Asha does everything well; Babul does everything, weaker quiz, assignment not graded yet; Chitra only one lesson.
  for (const it of I[1]) { await done(U.Asha, it); await done(U.Babul, it); }
  await done(U.Chitra, I[1][0]);
  await quiz(U.Asha, Q[1], 90); await quiz(U.Babul, Q[1], 40); await quiz(U.Babul, Q[1], 70);
  await submit(U.Asha, A[1], 9); await submit(U.Babul, A[1], null);
  await present(U.Asha, 1); await present(U.Babul, 1); await present(U.Chitra, 1, 'pending');
  // Day 2: only Babul works.
  for (const it of I[2]) await done(U.Babul, it);
  await quiz(U.Babul, Q[2], 100); await submit(U.Babul, A[2], 10); await present(U.Babul, 2);
});
test.after(() => stop());

test('day report: who is done, what each participant still has to do, ranked by day score', async () => {
  const ev = await dayEval.load(cid, { today: '2026-06-01' });
  assert.deepEqual(ev.days.map((d) => [d.day, d.started]), [[1, true], [2, true], [3, false]]);
  assert.equal(ev.days[0].items.length, 2, 'admin-only trainer guide is not counted');
  const r = dayEval.dayReport(ev, 1);
  const by = Object.fromEntries(r.list.map((x) => [x.name, x]));
  assert.equal(by.Asha.status, 'done');
  assert.equal(by.Asha.score, 96, '(100 attendance + 100 content + 90 quiz + 95 assignment) / 4');
  assert.equal(by.Asha.rank, 1);
  assert.equal(by.Babul.status, 'done', 'submitted counts as done even before grading');
  assert.deepEqual(by.Babul.quiz.map((q) => [q.pct, q.attempts]), [[70, 2]]);
  assert.equal(by.Babul.assignments[0].status, 'submitted');
  assert.equal(by.Babul.score, 80, '(100 + 100 + 70 + 50) / 4');
  assert.equal(by.Chitra.status, 'partial');
  assert.deepEqual(by.Chitra.missing, ['attendance pending', '1 lesson', 'quiz', 'assignment']);
  assert.equal(by.Chitra.rank, 3);
  assert.deepEqual([r.counts.done, r.counts.partial, r.counts.notStarted, r.counts.present, r.counts.quizTaken, r.counts.submitted], [2, 1, 0, 2, 2, 2]);
  const d2 = dayEval.dayReport(ev, 2);
  assert.equal(d2.list[0].name, 'Babul');
  assert.equal(d2.list.find((x) => x.name === 'Asha').status, 'not_started');
});

test('leaderboard ranks across the days that have started', async () => {
  const ev = await dayEval.load(cid, { today: '2026-06-01' });
  const lb = dayEval.leaderboard(ev, 3);
  assert.equal(lb.days.length, 2, 'Day 3 has not started, so it is not counted');
  assert.deepEqual(lb.list.map((x) => x.name), ['Babul', 'Asha', 'Chitra']);
  const b = lb.list[0];
  assert.equal(b.rank, 1);
  assert.equal(b.attendancePct, 100);
  assert.equal(b.contentPct, 100);
  assert.equal(b.quizAvg, 85);
  assert.equal(`${b.submitted}/${b.asgTotal}`, '2/2');
  assert.equal(b.daysDone, 2);
  assert.equal(lb.list[1].score, 48, 'Asha: day 1 = 96, day 2 = 0');
  assert.equal(dayEval.leaderboard(ev, 1).list[0].name, 'Asha', 'Day 1 only: Asha leads');
});

test('admin page shows the day report, filters and leaderboard; Excel has three sheets', async () => {
  let r = await admin.get(`/admin/courses/${cid}/evaluation?day=1`);
  assert.equal(r.status, 200);
  for (const s of ['Participant evaluation', 'DAY 1', 'Asha', 'Babul', 'Chitra', 'attendance pending', 'not taken', 'Remaining (1)', 'Done (2)']) assert.ok(r.text.includes(s), `page has ${s}`);
  r = await admin.get(`/admin/courses/${cid}/evaluation?day=1&filter=remaining`);
  assert.ok(r.text.includes('Chitra') && !r.text.includes('>Asha<'), 'remaining shows only who is not done');
  r = await admin.get(`/admin/courses/${cid}/evaluation?day=2&view=leaderboard`);
  assert.ok(r.text.includes('Leaderboard (Day 1 to 2)') && r.text.includes('🥇'));
  assert.match((await admin.get(`/admin/courses/${cid}`)).text, /\/evaluation">🏆 Evaluation/);

  const x = await admin.req('GET', `/admin/courses/${cid}/evaluation.xlsx?day=1`);
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-disposition'), /Evaluation-Day-1/);
  const files = unzip(Buffer.isBuffer(x.text) ? x.text : Buffer.from(await x.raw.arrayBuffer()));
  assert.deepEqual([...files['xl/workbook.xml'].toString().matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]), ['Day 1', 'Leaderboard', 'All days']);
  const s1 = files['xl/worksheets/sheet1.xml'].toString();
  for (const s of ['Asha', 'Chitra', 'In progress', 'attendance pending, 1 lesson, quiz, assignment', '2/2']) assert.ok(s1.includes(s), `Day sheet has ${s}`);
  assert.match(files['xl/styles.xml'].toString(), /FF0E7C86/, 'coloured header row');

  assert.notEqual((await new Client().req('GET', `/admin/courses/${cid}/evaluation`)).status, 200, 'admins only');
});
