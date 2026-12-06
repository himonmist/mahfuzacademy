'use strict';
/** Digital class attendance: trainer-shared codes, learner check-in, trainer approval, certificate by attendance. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register, adminLogin } = require('./helpers');
const db = require('../src/db');
const { seed } = require('../scripts/seed');
const util = require('../src/util');

let COURSE; // AI for Procurement Management: 3 classes, certificate by 100% attendance
let OTHER; // SmartDoc AI: 4 classes
let admin;
test.before(async () => {
  await start();
  await seed({ log: () => {} });
  COURSE = await db.one("SELECT * FROM courses WHERE slug = 'ai-for-procurement-management'");
  OTHER = await db.one("SELECT * FROM courses WHERE slug = 'smartdoc-ai-practical-ai-for-physicians'");
  admin = new Client();
  await adminLogin(admin);
});
test.after(() => stop());

let n = 0;
async function learner(courseId = COURSE.id, name = 'Class Participant') {
  const c = new Client();
  const email = `att${++n}-${Date.now()}@test.local`;
  await register(c, { name, email });
  const u = await db.one('SELECT id FROM users WHERE email = ?', email);
  if (courseId) await db.run("INSERT INTO enrollments (user_id, course_id, status, source) VALUES (?,?,'active','admin')", u.id, courseId);
  return { c, uid: u.id };
}
const session = (cid, no) => db.one('SELECT * FROM class_sessions WHERE course_id = ? AND class_no = ?', cid, no);
async function openCheckin(cid, no, minutes = '15') {
  const s = await session(cid, no);
  await admin.post(`/admin/sessions/${s.id}/open`, { minutes });
  return session(cid, no);
}
const record = (sid, uid) => db.one('SELECT * FROM attendance WHERE session_id = ? AND user_id = ?', sid, uid);

test('total classes on the course creates the class list; reducing it keeps classes with records', async () => {
  let r = await admin.post('/admin/courses', { title: 'Attendance Course', delivery_mode: 'physical', status: 'published', total_classes: '5', attendance_min_pct: '80', cert_rule: 'attendance' });
  const cid = Number(r.location.split('/').pop());
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM class_sessions WHERE course_id = ?', cid)).n, 5);
  const c = await db.one('SELECT * FROM courses WHERE id = ?', cid);
  assert.equal(c.total_classes, 5);
  assert.equal(c.attendance_min_pct, 80);
  assert.equal(c.cert_rule, 'attendance');
  const { uid } = await learner(cid);
  const s5 = await session(cid, 5);
  await admin.post(`/admin/sessions/${s5.id}/mark`, { user_id: String(uid), action: 'present' });
  r = await admin.post(`/admin/courses/${cid}`, { title: 'Attendance Course', delivery_mode: 'physical', status: 'published', total_classes: '3', cert_rule: 'attendance' });
  const nos = (await db.all('SELECT class_no FROM class_sessions WHERE course_id = ? ORDER BY class_no', cid)).map((x) => x.class_no);
  assert.deepEqual(nos, [1, 2, 3, 5], 'class 5 has a record, so it is kept');
  r = await admin.get(`/admin/courses/${cid}/attendance`);
  assert.equal(r.status, 200);
});

test('check-in with the trainer code creates a pending record; the trainer approves it', async () => {
  const { c, uid } = await learner(COURSE.id, 'Rina Akter');
  let r = await c.get(`/learn/${COURSE.id}/attendance`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('Check in'));
  const s = await openCheckin(COURSE.id, 1);
  assert.match(s.code, /^[A-Z2-9]{6}$/);
  r = await admin.get(`/admin/courses/${COURSE.id}/attendance`);
  assert.ok(r.text.includes(s.code), 'trainer sees the code to share');
  assert.ok(!(await c.get(`/learn/${COURSE.id}/attendance`)).text.includes(s.code), 'learners never see the code');

  await c.post(`/learn/${COURSE.id}/attendance`, { code: 'WRONG1' });
  assert.ok(!(await record(s.id, uid)), 'wrong code creates nothing');
  await c.post(`/learn/${COURSE.id}/attendance`, { code: ` ${s.code.slice(0, 3).toLowerCase()}-${s.code.slice(3)} ` });
  assert.equal((await record(s.id, uid)).status, 'pending');
  r = await c.get(`/learn/${COURSE.id}/attendance`);
  assert.ok(r.text.includes('Waiting for approval'));
  r = await admin.get(`/admin/courses/${COURSE.id}/attendance`);
  assert.ok(r.text.includes('Rina Akter'));
  await admin.post(`/admin/sessions/${s.id}/mark`, { user_id: String(uid), action: 'approve' });
  assert.equal((await record(s.id, uid)).status, 'approved');
  r = await c.get(`/me/progress/${COURSE.id}`);
  assert.ok(r.text.includes('33%'), 'attendance 1 of 3 shown in the progress tracker');
});

test('certificate is issued when attendance reaches the course minimum', async () => {
  const { c, uid } = await learner(COURSE.id, 'Full Attender');
  for (const no of [1, 2, 3]) {
    const s = await openCheckin(COURSE.id, no);
    await c.post(`/learn/${COURSE.id}/attendance`, { code: s.code });
    assert.equal((await record(s.id, uid)).status, 'pending');
    assert.ok(!(await db.one('SELECT id FROM certificates WHERE user_id = ? AND course_id = ?', uid, COURSE.id)), 'no certificate before approval');
    await admin.post(`/admin/sessions/${s.id}/approve-all`);
    await admin.post(`/admin/sessions/${s.id}/close`);
  }
  const cert = await db.one('SELECT * FROM certificates WHERE user_id = ? AND course_id = ?', uid, COURSE.id);
  assert.ok(cert, 'certificate issued at 100% attendance');
  assert.ok((await c.get('/me/certificates')).text.includes(cert.uid));
});

test('closed, expired, and other-course codes are refused', async () => {
  const { c, uid } = await learner();
  let s = await openCheckin(COURSE.id, 2);
  await admin.post(`/admin/sessions/${s.id}/close`);
  await c.post(`/learn/${COURSE.id}/attendance`, { code: s.code });
  assert.ok(!(await record(s.id, uid)), 'closed check-in refused');
  s = await openCheckin(COURSE.id, 2);
  await db.run("UPDATE class_sessions SET code_expires_at = now() - interval '1 minute' WHERE id = ?", s.id);
  await c.post(`/learn/${COURSE.id}/attendance`, { code: s.code });
  assert.ok(!(await record(s.id, uid)), 'expired code refused');
  const o = await openCheckin(OTHER.id, 1);
  await c.post(`/learn/${COURSE.id}/attendance`, { code: o.code });
  await c.post(`/learn/${OTHER.id}/attendance`, { code: o.code });
  assert.ok(!(await record(o.id, uid)), 'code from a course you are not enrolled in is refused');
  // a new code replaces the old one
  const first = await openCheckin(COURSE.id, 3);
  const second = await openCheckin(COURSE.id, 3);
  assert.notEqual(first.code, second.code);
  await c.post(`/learn/${COURSE.id}/attendance`, { code: first.code });
  assert.ok(!(await record(second.id, uid)));
});

test('guessing codes is blocked after repeated wrong attempts', async () => {
  const { c, uid } = await learner();
  const s = await openCheckin(COURSE.id, 1, '0');
  for (let i = 0; i < 8; i++) await c.post(`/learn/${COURSE.id}/attendance`, { code: `ZZZZZ${i + 2}` });
  const r = await c.post(`/learn/${COURSE.id}/attendance`, { code: s.code });
  assert.ok(!(await record(s.id, uid)), 'right code refused while blocked');
  assert.match((await c.follow(r)).text, /Too many wrong codes/);
});

test('only active participants can check in; learners cannot use trainer actions', async () => {
  const s = await openCheckin(COURSE.id, 1, '0');
  const outsider = await learner(null);
  let r = await outsider.c.post(`/learn/${COURSE.id}/attendance`, { code: s.code });
  assert.ok(!(await record(s.id, outsider.uid)));
  assert.notEqual((await outsider.c.get(`/learn/${COURSE.id}/attendance`)).status, 200);
  const expired = await learner();
  await db.run('UPDATE enrollments SET expires_at = ? WHERE user_id = ?', util.addDays(util.today(), -1), expired.uid);
  await expired.c.post(`/learn/${COURSE.id}/attendance`, { code: s.code });
  assert.ok(!(await record(s.id, expired.uid)), 'view-only enrolment cannot check in');
  const { c, uid } = await learner();
  r = await c.post(`/admin/sessions/${s.id}/mark`, { user_id: String(uid), action: 'present' });
  assert.ok([302, 403].includes(r.status));
  assert.ok(!(await record(s.id, uid)), 'a learner cannot mark themselves present via the admin route');
  r = await c.post(`/admin/sessions/${s.id}/open`);
  assert.equal((await session(COURSE.id, 1)).code, s.code, 'a learner cannot rotate the code');
  // admins can only mark enrolled participants
  await admin.post(`/admin/sessions/${s.id}/mark`, { user_id: String(outsider.uid), action: 'present' });
  assert.ok(!(await record(s.id, outsider.uid)));
});

test('trainer register: mark present/absent directly and export CSV', async () => {
  const { uid } = await learner(COURSE.id, 'Grid Person');
  const s = await session(COURSE.id, 2);
  await admin.post(`/admin/sessions/${s.id}/mark`, { user_id: String(uid), action: 'present', back: 'grid' });
  let rec = await record(s.id, uid);
  assert.equal(rec.status, 'approved');
  assert.equal(rec.source, 'trainer');
  await admin.post(`/admin/sessions/${s.id}/mark`, { user_id: String(uid), action: 'absent', back: 'grid' });
  rec = await record(s.id, uid);
  assert.equal(rec.status, 'rejected');
  const r = await admin.get(`/admin/courses/${COURSE.id}/attendance.csv`);
  assert.equal(r.status, 200);
  assert.match(r.text, /Grid Person/);
  assert.match(r.text, /Class 1","Class 2","Class 3/);
  const lr = await admin.get(`/admin/courses/${COURSE.id}/learners`);
  assert.equal(lr.status, 200);
  assert.ok(lr.text.includes('Attendance'));
});
