'use strict';
/** Admins reorder a module's materials (and quizzes/assignments) with ↑/↓ buttons or drag-and-drop. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, adminLogin } = require('./helpers');
const db = require('../src/db');

let admin; let cid; let mid; let other; const I = [];
const order = async (m = mid) => (await db.all('SELECT title FROM items WHERE module_id = ? ORDER BY position, id', m)).map((r) => r.title);

test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
  cid = await db.insert("INSERT INTO courses (title, slug, status) VALUES ('Order Course', 'order-course', 'published')");
  mid = await db.insert("INSERT INTO modules (course_id, title, day_no, position) VALUES (?, 'Class 1', 1, 1)", cid);
  other = await db.insert("INSERT INTO modules (course_id, title, day_no, position) VALUES (?, 'Class 2', 2, 2)", cid);
  // positions are course-wide and may tie: the page shows position, then id
  for (const [t, p] of [['A', 5], ['B', 5], ['C', 7], ['D', 9]]) I.push(await db.insert("INSERT INTO items (course_id, module_id, title, kind, body, position) VALUES (?, ?, ?, 'text', 'x', ?)", cid, mid, t, p));
  await db.insert("INSERT INTO items (course_id, module_id, title, kind, body, position) VALUES (?, ?, 'Other', 'text', 'x', 1)", cid, other);
});
test.after(stop);

test('course page shows reorder arrows and drag handles', async () => {
  const r = await admin.get(`/admin/courses/${cid}`);
  assert.match(r.text, new RegExp(`action="/admin/entries/item/${I[1]}/move"`));
  assert.match(r.text, /class="drag-handle"/);
  assert.match(r.text, /admin-order\.js/);
});

test('up / down / top / bottom move a material within its module only', async () => {
  let r = await admin.post(`/admin/entries/item/${I[2]}/move`, { dir: 'up' });
  assert.equal(r.status, 302);
  assert.match(r.location, new RegExp(`/admin/courses/${cid}#m${mid}`));
  assert.deepEqual(await order(), ['A', 'C', 'B', 'D']);
  await admin.post(`/admin/entries/item/${I[0]}/move`, { dir: 'down' });
  assert.deepEqual(await order(), ['C', 'A', 'B', 'D']);
  await admin.post(`/admin/entries/item/${I[3]}/move`, { dir: 'top' });
  assert.deepEqual(await order(), ['D', 'C', 'A', 'B']);
  await admin.post(`/admin/entries/item/${I[3]}/move`, { dir: 'up' }); // already first: no change
  assert.deepEqual(await order(), ['D', 'C', 'A', 'B']);
  assert.deepEqual(await order(other), ['Other']);
});

test('drag-and-drop saves the full order and ignores foreign ids', async () => {
  const foreign = (await db.one("SELECT id FROM items WHERE title = 'Other'")).id;
  const r = await admin.post('/admin/entries/item/order', { ids: [I[1], I[0], foreign, 'x'].join(',') });
  assert.equal(r.status, 302);
  assert.deepEqual(await order(), ['B', 'A', 'D', 'C']); // missing ids keep their relative order at the end
  assert.deepEqual(await order(other), ['Other']);
});

test('quizzes and assignments reorder too; unknown types are refused', async () => {
  const q1 = await db.insert("INSERT INTO quizzes (course_id, module_id, title, position) VALUES (?, ?, 'Q1', 1)", cid, mid);
  const q2 = await db.insert("INSERT INTO quizzes (course_id, module_id, title, position) VALUES (?, ?, 'Q2', 2)", cid, mid);
  await admin.post(`/admin/entries/quiz/${q2}/move`, { dir: 'up' });
  assert.deepEqual((await db.all('SELECT id FROM quizzes WHERE module_id = ? ORDER BY position, id', mid)).map((x) => x.id), [q2, q1]);
  const r = await admin.post(`/admin/entries/users/${q1}/move`, { dir: 'up' });
  assert.equal(r.location, '/admin/courses');
});

test('reordering requires an admin', async () => {
  const anon = new Client();
  const r = await anon.post(`/admin/entries/item/${I[0]}/move`, { dir: 'down' });
  assert.notEqual(r.status, 200);
  assert.deepEqual(await order(), ['B', 'A', 'D', 'C']);
});
