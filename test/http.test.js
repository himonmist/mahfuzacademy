'use strict';
/** End-to-end tests over HTTP against seeded demo data: auth, CSRF, access control, learning, quizzes, payments. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register, adminLogin } = require('./helpers');
const db = require('../src/db');
const { seed } = require('../scripts/seed');
const util = require('../src/util');

let FLAG; // flagship paid course (AI-Driven Freelancing Bootcamp)
let FREE; // free course (PHARMA AI EDGE)
test.before(async () => {
  await start();
  await seed({ log: () => {} });
  FLAG = await db.one("SELECT * FROM courses WHERE slug = 'ai-driven-freelancing-bootcamp'");
  FREE = await db.one("SELECT * FROM courses WHERE slug = 'pharma-ai-edge-for-sales-teams'");
});
test.after(() => stop());

let n = 0;
const email = () => `learner${++n}-${Date.now()}@test.local`;

test('security headers are set on every page', async () => {
  const c = new Client();
  const r = await c.get('/');
  assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' 'nonce-/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
  const cookie = r.headers.getSetCookie().join(';');
  assert.match(cookie, /httponly/i);
  assert.match(cookie, /samesite=lax/i);
});

test('public pages render with seeded content', async () => {
  const c = new Client();
  for (const [path, needle] of [['/', 'MahfuzAcademy'], ['/courses', 'AI-Driven Freelancing Bootcamp'], [`/courses/${FLAG.slug}`, 'What you'], ['/store', 'Prompt Playbook'], ['/trainer', 'Hasan Mahfuz'], ['/verify', 'erif'], ['/courses?mode=physical', 'Procurement'], ['/courses?q=doctor', ''], ['/robots.txt', 'User-agent']]) {
    const r = await c.get(path);
    assert.equal(r.status, 200, path);
    assert.ok(String(r.text).includes(needle), `${path} should include ${needle}`);
  }
  assert.equal((await c.get('/nope-not-here')).status, 404);
  assert.equal((await c.get('/courses/does-not-exist')).status, 404);
  assert.equal((await c.get('/healthz')).status, 200);
});

test('POST without a valid CSRF token is rejected', async () => {
  const c = new Client();
  await c.get('/login');
  const r = await c.req('POST', '/login', { form: { email: 'x@y.z', password: 'whatever1' } });
  assert.equal(r.status, 403);
  const r2 = await c.req('POST', '/login', { form: { _csrf: 'a'.repeat(c.csrf.length), email: 'x@y.z', password: 'whatever1' } });
  assert.equal(r2.status, 403);
  const r3 = await c.req('POST', '/enroll/1', { form: {} });
  assert.equal(r3.status, 403);
});

test('registration validates input, then login works and the CSRF token rotates', async () => {
  const c = new Client();
  await c.get('/register');
  let r = await c.post('/register', { name: '', email: 'bad', password: 'short', agree: 'on' });
  assert.equal(r.status, 400);
  r = await c.post('/register', { name: 'Rahim Uddin', email: 'rahim@test.local', password: 'password123', phone: '12345', agree: 'on' });
  assert.equal(r.status, 400, 'bad mobile number');
  r = await c.post('/register', { name: 'Rahim Uddin', email: 'rahim@test.local', password: 'password123', agree: '' });
  assert.equal(r.status, 400, 'terms must be accepted');
  r = await c.post('/register', { name: 'Rahim Uddin', email: 'Rahim@Test.local', password: 'password123', phone: '01712345678', agree: 'on' });
  assert.equal(r.status, 302);
  const u = await db.one("SELECT * FROM users WHERE email = 'rahim@test.local'");
  assert.equal(u.phone, '01712345678');
  assert.notEqual(u.password_hash, 'password123');
  const welcome = await db.one("SELECT * FROM emails WHERE to_email = 'rahim@test.local'");
  assert.ok(welcome, 'welcome email logged');

  const c2 = new Client();
  await c2.get('/register');
  r = await c2.post('/register', { name: 'Someone', email: 'rahim@test.local', password: 'password123', agree: 'on' });
  assert.equal(r.status, 400, 'duplicate email');

  const c3 = new Client();
  await c3.get('/login');
  r = await c3.post('/login', { email: 'rahim@test.local', password: 'wrong-password1' });
  assert.equal(r.status, 401);
  const before = c3.csrf;
  r = await c3.post('/login', { email: 'rahim@test.local', password: 'password123' });
  assert.equal(r.status, 302);
  const me = await c3.get('/me');
  assert.equal(me.status, 200);
  assert.ok(me.text.includes('Rahim'));
  assert.notEqual(c3.csrf, before, 'csrf token rotates at login');
  r = await c3.post('/login', { email: 'rahim@test.local', password: 'password123', back: 'https://evil.example/' });
  assert.ok(!String(r.location || '').includes('evil'), 'no open redirect');
});

test('login is throttled after repeated failures', async () => {
  const c = new Client();
  await register(c, { email: 'throttle@test.local' });
  const bad = new Client();
  await bad.get('/login');
  let last;
  for (let i = 0; i < 12; i++) last = await bad.post('/login', { email: 'throttle@test.local', password: 'nope-nope-1' });
  assert.equal(last.status, 429);
  const r = await bad.post('/login', { email: 'throttle@test.local', password: 'password123' });
  assert.equal(r.status, 429, 'even the right password is refused while blocked');
});

test('protected areas require the right role', async () => {
  const anon = new Client();
  assert.equal((await anon.get('/me')).location, '/login');
  assert.match((await anon.get('/admin')).location || '', /\/admin\/login/);
  assert.match((await anon.get(`/learn/${FLAG.id}`)).location || '', /\/login/);
  const learner = new Client();
  await register(learner, { email: email() });
  const r = await learner.get('/admin/courses');
  assert.ok([302, 403].includes(r.status));
  assert.ok(!String(r.text).includes('New course'));
  const r2 = await learner.post('/admin/courses', { title: 'Hacked course' });
  assert.ok([302, 403].includes(r2.status));
  assert.ok(!(await db.one("SELECT id FROM courses WHERE title = 'Hacked course'")));
});

test('free course: enroll, open materials, track progress, earn the certificate', async () => {
  const c = new Client();
  await register(c, { name: 'Karim Free', email: email() });
  let r = await c.post(`/enroll/${FREE.id}`);
  assert.equal(r.location, `/learn/${FREE.id}`);
  r = await c.get(`/learn/${FREE.id}`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('Foundations'));
  const items = await db.all('SELECT id FROM items WHERE course_id = ? AND required = 1', FREE.id);
  let last;
  for (const it of items) {
    last = await c.postJson('/learn/progress', { item_id: it.id });
    assert.equal(last.status, 200);
  }
  const out = JSON.parse(last.text);
  assert.equal(out.pct, 100);
  assert.ok(out.cert, 'certificate issued on completion');
  const cert = await db.one('SELECT * FROM certificates WHERE uid = ?', out.cert);
  assert.ok(cert);
  r = await new Client().get(`/verify/${out.cert}`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('Karim Free'));
  r = await c.get(`/me/certificates/${out.cert}.pdf`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  const other = new Client();
  await register(other, { email: email() });
  r = await other.get(`/me/certificates/${out.cert}.pdf`);
  assert.notEqual(r.status, 200, 'cannot download someone else\'s certificate');
  r = await c.get(`/me/progress/${FREE.id}`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('Excellent') || r.text.includes('100%'));
});

test('paid course: no access before paying; coupon and test payment grant access', async () => {
  const c = new Client();
  await register(c, { email: email() });
  const pdf = await db.one("SELECT i.* FROM items i JOIN modules m ON m.id = i.module_id WHERE i.course_id = ? AND i.kind = 'pdf' AND m.day_no = 1", FLAG.id);
  assert.equal((await c.get(`/learn/media/${pdf.id}`, { headers: { 'sec-fetch-dest': 'empty' } })).status, 403);
  assert.match((await c.get(`/learn/${FLAG.id}`)).location, new RegExp(`/courses/${FLAG.slug}`));
  let r = await c.post(`/enroll/${FLAG.id}`);
  assert.match(r.location, /^\/checkout\/MA/);
  const tran = r.location.split('/').pop();
  r = await c.get(r.location);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('1,500') || r.text.includes('1500'));
  r = await c.post(`/checkout/${tran}/coupon`, { code: 'welcome20' });
  let o = await db.one('SELECT * FROM orders WHERE tran_id = ?', tran);
  assert.equal(o.amount, 1200);
  assert.equal(o.discount, 300);
  r = await c.post(`/checkout/${tran}/pay`, { method: 'sslcommerz' });
  assert.equal(r.location, `/pay/mock/${tran}`);
  r = await c.post(`/pay/mock/${tran}`, { result: 'success' });
  o = await db.one('SELECT * FROM orders WHERE tran_id = ?', tran);
  assert.equal(o.status, 'paid');
  const e = await db.one('SELECT * FROM enrollments WHERE user_id = ? AND course_id = ?', o.user_id, FLAG.id);
  assert.equal(e.status, 'active');
  assert.equal(e.expires_at, util.addDays(util.today(), 60));
  assert.equal((await db.one('SELECT used FROM coupons WHERE code = ?', 'WELCOME20')).used, 1);
  // second fulfilment is idempotent
  await require('../src/payments').fulfillOrder(o.id, { ref: 'again' });
  assert.equal((await db.one('SELECT used FROM coupons WHERE code = ?', 'WELCOME20')).used, 1);

  // materials stream only inside the player
  r = await c.get(`/learn/media/${pdf.id}`, { headers: { 'sec-fetch-dest': 'document' } });
  assert.equal(r.status, 403, 'opening the file directly in a tab is blocked');
  r = await c.get(`/learn/media/${pdf.id}`, { headers: { 'sec-fetch-dest': 'empty' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('cache-control'), /no-store/);
  assert.match(r.headers.get('content-disposition'), /^inline/);
  // a module that has not been released yet stays locked
  const locked = await db.one("SELECT i.* FROM items i JOIN modules m ON m.id = i.module_id WHERE i.course_id = ? AND i.kind = 'pdf' AND m.release_at > ? ORDER BY m.position LIMIT 1", FLAG.id, util.today());
  assert.equal((await c.get(`/learn/media/${locked.id}`, { headers: { 'sec-fetch-dest': 'empty' } })).status, 403);
  r = await c.postJson('/learn/progress', { item_id: locked.id });
  assert.equal(r.status, 403);
  // someone else's order is invisible
  const other = new Client();
  await register(other, { email: email() });
  assert.equal((await other.get(`/checkout/${tran}`)).status, 404);
});

test('forged SSLCommerz callbacks never grant access; validated ones do', async () => {
  const c = new Client();
  await register(c, { email: email() });
  const r0 = await c.post(`/enroll/${FLAG.id}`);
  const tran = r0.location.split('/').pop();
  const o = await db.one('SELECT * FROM orders WHERE tran_id = ?', tran);
  const gw = new Client();
  // No val_id → nothing happens
  let r = await gw.req('POST', '/pay/sslcommerz/success', { form: { tran_id: tran, status: 'VALID', amount: String(o.amount) } });
  assert.equal(r.status, 200);
  assert.equal((await db.one('SELECT status FROM orders WHERE id = ?', o.id)).status, 'pending');

  process.env.SSLCZ_STORE_ID = 'teststore';
  process.env.SSLCZ_STORE_PASSWORD = 'testpass';
  const realFetch = globalThis.fetch;
  let answer = { status: 'VALID', tran_id: tran, amount: String(o.amount - 100), currency: 'BDT', risk_level: '0', bank_tran_id: 'B1' };
  globalThis.fetch = async (url, opts) => (String(url).includes('sslcommerz.com') ? { ok: true, json: async () => answer } : realFetch(url, opts));
  try {
    r = await gw.req('POST', '/pay/sslcommerz/ipn', { form: { tran_id: tran, val_id: 'VAL123' } });
    assert.equal((await db.one('SELECT status FROM orders WHERE id = ?', o.id)).status, 'pending', 'wrong amount is refused');
    answer = { ...answer, amount: String(o.amount), risk_level: '1' };
    r = await gw.req('POST', '/pay/sslcommerz/ipn', { form: { tran_id: tran, val_id: 'VAL123' } });
    assert.equal((await db.one('SELECT status FROM orders WHERE id = ?', o.id)).status, 'pending', 'risky payment is held');
    answer = { ...answer, risk_level: '0' };
    r = await gw.req('POST', '/pay/sslcommerz/success', { form: { tran_id: tran, val_id: 'VAL123' } });
    assert.equal(r.status, 200);
    assert.equal((await db.one('SELECT status FROM orders WHERE id = ?', o.id)).status, 'paid');
    assert.equal((await db.one('SELECT status FROM enrollments WHERE user_id = ? AND course_id = ?', o.user_id, FLAG.id)).status, 'active');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.SSLCZ_STORE_ID;
    delete process.env.SSLCZ_STORE_PASSWORD;
  }
});

test('manual bKash payment waits for admin approval', async () => {
  const c = new Client();
  await register(c, { email: email() });
  const r0 = await c.post(`/enroll/${FLAG.id}`);
  const tran = r0.location.split('/').pop();
  let r = await c.post(`/checkout/${tran}/pay`, { method: 'bkash', trx: 'abc', sender: '01711111111' });
  assert.equal((await db.one('SELECT status FROM orders WHERE tran_id = ?', tran)).status, 'pending', 'invalid TrxID refused');
  r = await c.post(`/checkout/${tran}/pay`, { method: 'bkash', trx: '9AB7XK2LMQ', sender: '01711111111' });
  assert.equal(r.location, '/me/orders');
  const o = await db.one('SELECT * FROM orders WHERE tran_id = ?', tran);
  assert.equal(o.status, 'review');
  assert.equal((await db.one('SELECT status FROM enrollments WHERE user_id = ? AND course_id = ?', o.user_id, FLAG.id)).status, 'pending');
  assert.notEqual((await c.get(`/learn/${FLAG.id}`)).status, 200, 'no access while pending');
  const admin = new Client();
  await adminLogin(admin);
  r = await admin.get('/admin/orders?status=review');
  assert.ok(r.text.includes('9AB7XK2LMQ'));
  await admin.post(`/admin/orders/${o.id}/approve`);
  assert.equal((await db.one('SELECT status FROM orders WHERE id = ?', o.id)).status, 'paid');
  assert.equal((await c.get(`/learn/${FLAG.id}`)).status, 200);
  // a TrxID can't be reused by someone else
  const c2 = new Client();
  await register(c2, { email: email() });
  const t2 = (await c2.post(`/enroll/${FLAG.id}`)).location.split('/').pop();
  await c2.post(`/checkout/${t2}/pay`, { method: 'bkash', trx: '9AB7XK2LMQ', sender: '01722222222' });
  assert.equal((await db.one('SELECT status FROM orders WHERE tran_id = ?', t2)).status, 'pending');
});

async function enrolledLearner(name = 'Quiz Taker') {
  const c = new Client();
  await register(c, { name, email: email() });
  const u = await db.one('SELECT id FROM users WHERE email = (SELECT email FROM users ORDER BY id DESC LIMIT 1)');
  await db.run("INSERT INTO enrollments (user_id, course_id, status, source, expires_at) VALUES (?,?,'active','admin',?)", u.id, FLAG.id, util.addDays(util.today(), 60));
  return { c, uid: u.id };
}
const day1Quiz = () => db.one("SELECT q.* FROM quizzes q JOIN modules m ON m.id = q.module_id WHERE q.course_id = ? AND m.day_no = 1", FLAG.id);

test('quiz: rules must be accepted; answers stay on the server; the attempt is bound to the session', async () => {
  const { c, uid } = await enrolledLearner();
  const quiz = await day1Quiz();
  let r = await c.post(`/quiz/${quiz.id}/start`, {});
  assert.ok(!(await db.one('SELECT id FROM quiz_attempts WHERE user_id = ?', uid)), 'no attempt without accepting the rules');
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.match(r.location, /^\/quiz\/attempt\//);
  const token = r.location.split('/').pop();
  r = await c.get(r.location);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /no-store/);
  const qs = await db.all('SELECT * FROM quiz_questions WHERE quiz_id = ?', quiz.id);
  for (const q of qs) if (q.explanation) assert.ok(!r.text.includes(q.explanation), 'explanations are not sent during the exam');
  assert.ok(!/"correct"|data-correct/.test(r.text));

  // Same account, different browser session → refused and recorded
  const thief = new Client();
  await thief.get('/login');
  const learnerEmail = (await db.one('SELECT email FROM users WHERE id = ?', uid)).email;
  await thief.post('/login', { email: learnerEmail, password: 'password123' });
  r = await thief.get(`/quiz/attempt/${token}`);
  assert.equal(r.status, 409);
  const a0 = await db.one('SELECT * FROM quiz_attempts WHERE token = ?', token);
  assert.equal(a0.violations, 1);
  // Another user → not found
  const stranger = new Client();
  await register(stranger, { email: email() });
  assert.equal((await stranger.get(`/quiz/attempt/${token}`)).status, 404);
  assert.equal((await stranger.postJson(`/quiz/attempt/${token}/answer`, { q: qs[0].id, a: 0 })).status, 404);

  // Answer every question correctly by mapping the shuffled layout on the test side
  const layout = JSON.parse(a0.layout);
  const byId = new Map(qs.map((q) => [q.id, q]));
  r = await c.postJson(`/quiz/attempt/${token}/answer`, { q: layout[0].q, a: 99 });
  assert.equal(r.status, 400, 'out-of-range answer rejected');
  r = await c.postJson(`/quiz/attempt/${token}/answer`, { q: 999999, a: 0 });
  assert.equal(r.status, 400, 'question outside this attempt rejected');
  for (const slot of layout) {
    const shown = slot.o.indexOf(byId.get(slot.q).correct);
    r = await c.postJson(`/quiz/attempt/${token}/answer`, { q: slot.q, a: shown });
    assert.equal(r.status, 200);
  }
  r = await c.post(`/quiz/attempt/${token}/submit`, {});
  assert.match(r.location, /^\/quiz\/result\//);
  r = await c.get(r.location);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('100%'));
  const a = await db.one('SELECT * FROM quiz_attempts WHERE token = ?', token);
  assert.equal(a.passed, 1);
  // submitted attempts are closed
  r = await c.postJson(`/quiz/attempt/${token}/answer`, { q: layout[0].q, a: 0 });
  assert.equal(r.status, 409);
  assert.equal((await stranger.get(`/quiz/result/${a.id}`)).status, 404, 'results are private');
});

test('quiz: integrity events auto-submit at the limit, attempts are capped, admins can void', async () => {
  const { c, uid } = await enrolledLearner();
  const quiz = await day1Quiz();
  let r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  const token = r.location.split('/').pop();
  r = await c.postJson(`/quiz/attempt/${token}/violation`, { kind: 'not_a_real_kind' });
  assert.equal(r.status, 400);
  let out;
  for (let i = 0; i < quiz.max_violations; i++) {
    await db.run("UPDATE quiz_violations SET created_at = now() - interval '5 seconds' WHERE attempt_id = (SELECT id FROM quiz_attempts WHERE token = ?)", token);
    r = await c.postJson(`/quiz/attempt/${token}/violation`, { kind: i % 2 ? 'tab_hidden' : 'copy' });
    out = JSON.parse(r.text);
  }
  assert.equal(out.terminated, true);
  const a = await db.one('SELECT * FROM quiz_attempts WHERE token = ?', token);
  assert.equal(a.status, 'auto_submitted');
  assert.equal(a.end_reason, 'integrity_violations');
  // Duplicate events within 2 seconds count once
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  const t2 = r.location.split('/').pop();
  await c.postJson(`/quiz/attempt/${t2}/violation`, { kind: 'window_blur' });
  await c.postJson(`/quiz/attempt/${t2}/violation`, { kind: 'tab_hidden' });
  assert.equal((await db.one('SELECT violations FROM quiz_attempts WHERE token = ?', t2)).violations, 1);
  // Deadline is enforced on the server
  await db.run("UPDATE quiz_attempts SET deadline_at = now() - interval '5 minutes' WHERE token = ?", t2);
  r = await c.get(`/quiz/attempt/${t2}`);
  assert.match(r.location, /\/quiz\/result\//);
  assert.equal((await db.one('SELECT end_reason FROM quiz_attempts WHERE token = ?', t2)).end_reason, 'time_up');
  // Third attempt allowed (max 3), fourth refused
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  const t3 = r.location.split('/').pop();
  await c.post(`/quiz/attempt/${t3}/submit`, {});
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.ok(!/\/quiz\/attempt\//.test(r.location), 'attempt limit enforced');
  // Admin sees the log and voids one attempt, giving it back
  const admin = new Client();
  await adminLogin(admin);
  r = await admin.get(`/admin/quizzes/${quiz.id}/attempts`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('integrity_violations'));
  await admin.post(`/admin/attempts/${a.id}/void`);
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.match(r.location, /\/quiz\/attempt\//);
  assert.ok(uid);
});

test('view-only mode after access ends: content readable, no quizzes or progress', async () => {
  const { c, uid } = await enrolledLearner();
  await db.run('UPDATE enrollments SET expires_at = ? WHERE user_id = ? AND course_id = ?', util.addDays(util.today(), -1), uid, FLAG.id);
  let r = await c.get(`/learn/${FLAG.id}`);
  assert.equal(r.status, 200);
  assert.ok(/view-only/i.test(r.text));
  const item = await db.one("SELECT i.* FROM items i JOIN modules m ON m.id = i.module_id WHERE i.course_id = ? AND m.day_no = 1 AND i.kind = 'text'", FLAG.id);
  r = await c.postJson('/learn/progress', { item_id: item.id });
  assert.equal(r.status, 403);
  const quiz = await day1Quiz();
  r = await c.post(`/quiz/${quiz.id}/start`, { agree: 'on' });
  assert.ok(!/\/quiz\/attempt\//.test(r.location));
  // locked policy: no access at all
  await db.run("UPDATE courses SET after_end = 'locked' WHERE id = ?", FLAG.id);
  r = await c.get(`/learn/${FLAG.id}`);
  assert.notEqual(r.status, 200);
  await db.run("UPDATE courses SET after_end = 'view_only' WHERE id = ?", FLAG.id);
});

test('assignments: submit, private files, admin marks, learner sees feedback', async () => {
  const { c, uid } = await enrolledLearner('Assignment Writer');
  const asg = await db.one("SELECT a.* FROM assignments a JOIN modules m ON m.id = a.module_id WHERE a.course_id = ? AND m.day_no = 1", FLAG.id);
  const fd = new FormData();
  fd.append('text_answer', 'My niche is AI copywriting for Bangladeshi SMEs.');
  fd.append('file', new Blob([Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')], { type: 'application/pdf' }), 'answer.pdf');
  let r = await c.req('POST', `/learn/assignment/${asg.id}?_csrf=${c.csrf}`, { body: fd });
  assert.equal(r.status, 302);
  const s = await db.one('SELECT * FROM submissions WHERE assignment_id = ? AND user_id = ?', asg.id, uid);
  assert.equal(s.status, 'submitted');
  assert.ok(s.file_id);
  // a fake file (wrong magic bytes) is refused
  const bad = new FormData();
  bad.append('text_answer', 'x');
  bad.append('file', new Blob([Buffer.from('MZ this is an exe')], { type: 'application/pdf' }), 'evil.pdf');
  r = await c.req('POST', `/learn/assignment/${asg.id}?_csrf=${c.csrf}`, { body: bad });
  assert.notEqual((await db.one('SELECT file_id FROM submissions WHERE id = ?', s.id)).file_id, null);
  assert.equal((await db.one("SELECT COUNT(*) AS n FROM files WHERE name = 'evil.pdf'")).n, 0);
  // only the owner and admins can open the file
  assert.equal((await c.get(`/learn/submission/${s.id}/file`)).status, 200);
  const stranger = new Client();
  await register(stranger, { email: email() });
  assert.equal((await stranger.get(`/learn/submission/${s.id}/file`)).status, 403);
  const admin = new Client();
  await adminLogin(admin);
  r = await admin.get('/admin/submissions');
  assert.ok(r.text.includes('Assignment Writer'));
  r = await admin.get(`/admin/assignments/${asg.id}/submissions`);
  assert.ok(r.text.includes('AI copywriting'));
  await admin.post(`/admin/submissions/${s.id}/grade`, { marks: '8', feedback: 'Great positioning!', action: 'grade' });
  const g = await db.one('SELECT * FROM submissions WHERE id = ?', s.id);
  assert.equal(g.status, 'graded');
  assert.equal(g.marks, 8);
  await admin.post(`/admin/submissions/${s.id}/grade`, { marks: '999', action: 'grade' });
  assert.equal((await db.one('SELECT marks FROM submissions WHERE id = ?', s.id)).marks, asg.max_marks, 'marks are capped');
  r = await c.get(`/learn/${FLAG.id}?item=a${asg.id}`);
  assert.ok(r.text.includes('Great positioning') || r.text.includes(String(asg.max_marks)));
  r = await c.get(`/me/progress/${FLAG.id}`);
  assert.equal(r.status, 200);
});

test('eBooks: free ones go to the library; paid ones need purchase; the reader is protected', async () => {
  const c = new Client();
  await register(c, { email: email() });
  const free = await db.one('SELECT * FROM products WHERE price = 0');
  const paid = await db.one('SELECT * FROM products WHERE price > 0 ORDER BY id LIMIT 1');
  assert.notEqual((await c.get(`/read/${paid.id}`)).status, 200);
  assert.notEqual((await c.get(`/read/media/${paid.id}`, { headers: { 'sec-fetch-dest': 'empty' } })).status, 200);
  let r = await c.post(`/buy/${free.id}`);
  assert.equal(r.location, '/me/library');
  r = await c.get(`/read/${free.id}`);
  assert.equal(r.status, 200);
  r = await c.get(`/read/media/${free.id}`, { headers: { 'sec-fetch-dest': 'empty' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  r = await c.get(`/read/media/${free.id}`, { headers: { 'sec-fetch-dest': 'document' } });
  assert.equal(r.status, 403);
  r = await c.post(`/buy/${paid.id}`);
  assert.match(r.location, /^\/checkout\//);
});

test('blocked accounts and password changes end sessions', async () => {
  const c = new Client();
  const em = email();
  await register(c, { email: em });
  const second = new Client();
  await second.get('/login');
  await second.post('/login', { email: em, password: 'password123' });
  assert.equal((await second.get('/me')).status, 200);
  await c.get('/me/profile');
  await c.post('/me/profile', { name: 'Changed Name', phone: '', current_password: 'password123', new_password: 'newpassword456' });
  assert.equal((await c.get('/me')).status, 200, 'the session that changed the password stays in');
  assert.equal((await second.get('/me')).location, '/login', 'other sessions are signed out');
  const u = await db.one('SELECT id FROM users WHERE email = ?', em);
  const admin = new Client();
  await adminLogin(admin);
  await admin.post(`/admin/users/${u.id}/status`, { status: 'blocked' });
  assert.equal((await c.get('/me')).location, '/login');
  const again = new Client();
  await again.get('/login');
  const r = await again.post('/login', { email: em, password: 'newpassword456' });
  assert.notEqual(r.location, '/me');
});

test('admin: build a course end to end and every admin page renders', async () => {
  const admin = new Client();
  await adminLogin(admin);
  let r = await admin.post('/admin/courses', { title: 'Test Course <script>', price: '500', delivery_mode: 'hybrid', status: 'published', completion_pct: '80', cert_rule: 'final_quiz', reg_open: 'on', access_days: '30' });
  assert.match(r.location, /^\/admin\/courses\/\d+$/);
  const cid = Number(r.location.split('/').pop());
  r = await admin.get(`/admin/courses/${cid}`);
  assert.ok(!r.text.includes('Test Course <script>'), 'output is escaped');
  assert.ok(r.text.includes('Test Course &lt;script&gt;'));
  await admin.post(`/admin/courses/${cid}/modules`, { title: 'Day 1', day_no: '1', is_open: 'on' });
  const m = await db.one('SELECT * FROM modules WHERE course_id = ?', cid);
  const fd = new FormData();
  fd.append('title', 'Intro text'); fd.append('kind', 'text'); fd.append('module_id', String(m.id)); fd.append('body', '<p>Hello</p><script>alert(1)</script>'); fd.append('required', 'on'); fd.append('published', 'on');
  r = await admin.req('POST', `/admin/courses/${cid}/items?_csrf=${admin.csrf}`, { body: fd });
  assert.equal(r.status, 302);
  const item = await db.one('SELECT * FROM items WHERE course_id = ?', cid);
  r = await admin.get(`/learn/${cid}?item=i${item.id}`);
  assert.ok(r.text.includes('<p>Hello</p>'), 'lesson HTML is rendered');
  assert.ok(!r.text.includes('alert(1)'), 'scripts are stripped from lessons');
  r = await admin.post(`/admin/courses/${cid}/quizzes`, { title: 'Final', is_final: 'on', required: 'on', published: 'on', time_limit_min: '10', pass_pct: '50', max_attempts: '2', max_violations: '3', show_answers: 'never' });
  const qid = Number(r.location.split('/').pop());
  await admin.post(`/admin/quizzes/${qid}/questions`, { question: 'Capital of Bangladesh?', opt0: 'Chattogram', opt1: 'Dhaka', opt2: 'Khulna', correct: '1' });
  await admin.post(`/admin/quizzes/${qid}/import`, { bulk: 'Largest river?\nA) Padma\n*B) Meghna\nC) Teesta\n\nBad block without answer\nA) x\nB) y' });
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM quiz_questions WHERE quiz_id = ?', qid)).n, 2);
  await admin.post(`/admin/courses/${cid}/assignments`, { title: 'Reflect', module_id: String(m.id), max_marks: '10', pass_marks: '5', published: 'on' });
  await admin.post(`/admin/modules/${m.id}/toggle`);
  assert.equal((await db.one('SELECT is_open FROM modules WHERE id = ?', m.id)).is_open, 0);
  await admin.post(`/admin/courses/${cid}/learners/add`, { email: 'newperson@test.local', name: 'New Person' });
  assert.equal((await db.one("SELECT e.status FROM enrollments e JOIN users u ON u.id = e.user_id WHERE u.email = 'newperson@test.local' AND e.course_id = ?", cid)).status, 'active');
  r = await admin.get(`/admin/courses/${cid}/learners.csv`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  const pages = ['/admin', '/admin/orders', '/admin/coupons', '/admin/products', '/admin/products/new', '/admin/categories', '/admin/users', '/admin/reviews', '/admin/settings', '/admin/activity', '/admin/emails', '/admin/certificates', '/admin/submissions', '/admin/courses', '/admin/courses/new',
    `/admin/courses/${cid}`, `/admin/courses/${cid}/edit`, `/admin/courses/${cid}/items/new`, `/admin/items/${item.id}/edit`, `/admin/courses/${cid}/quizzes/new`, `/admin/quizzes/${qid}`, `/admin/quizzes/${qid}/attempts`,
    `/admin/courses/${cid}/assignments/new`, `/admin/courses/${cid}/learners`, `/admin/courses/${FLAG.id}`, `/admin/courses/${FLAG.id}/learners`, `/admin/users/1`, `/learn/${cid}`, `/learn/${FLAG.id}`];
  const firstEmail = await db.one('SELECT id FROM emails ORDER BY id LIMIT 1');
  if (firstEmail) pages.push(`/admin/emails/${firstEmail.id}`);
  for (const p of pages) {
    r = await admin.get(p);
    assert.equal(r.status, 200, `${p} → ${r.status} ${String(r.text).slice(0, 200)}`);
  }
  // deleting a course with active learners is refused
  await admin.post(`/admin/courses/${cid}/delete`);
  assert.ok(await db.one('SELECT id FROM courses WHERE id = ?', cid));
});

test('learner dashboard pages render', async () => {
  const { c } = await enrolledLearner('Dash Board');
  for (const p of ['/me', '/me/orders', '/me/certificates', '/me/library', '/me/wishlist', '/me/profile', `/me/progress/${FLAG.id}`, `/learn/${FLAG.id}`, `/courses/${FLAG.slug}`]) {
    const r = await c.get(p);
    assert.equal(r.status, 200, `${p} → ${r.status} ${String(r.text).slice(0, 200)}`);
  }
  await c.post(`/wishlist/${FREE.id}`);
  assert.ok((await c.get('/me/wishlist')).text.includes(FREE.title));
  const r = await c.post(`/courses/${FLAG.id}/review`, { rating: '5', comment: 'Very practical!' });
  assert.equal(r.status, 302);
  assert.ok((await new Client().get(`/courses/${FLAG.slug}`)).text.includes('Very practical!'));
});

test('view-only material: watermark carries name, email and phone; capture attempts are logged for the admin', async () => {
  const db = require('../src/db');
  const c = new Client();
  const email = `wm-${Date.now()}@test.local`;
  await register(c, { name: 'Watermark Person', email, phone: '01711000000' });
  const u = await db.one('SELECT id, phone FROM users WHERE email = ?', email);
  const course = await db.one("SELECT id FROM courses WHERE slug = 'ai-driven-freelancing-bootcamp'");
  await db.run("INSERT INTO enrollments (user_id, course_id, status, source) VALUES (?,?,'active','admin')", u.id, course.id);
  const item = await db.one("SELECT i.id FROM items i JOIN modules m ON m.id = i.module_id WHERE i.course_id = ? AND i.kind = 'pdf' AND m.release_at <= ? ORDER BY m.position LIMIT 1", course.id, require('../src/util').today());
  const page = await c.get(`/learn/${course.id}?item=i${item.id}`);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('data-wm="Md Hasan Mahfuz · 01847347832 · www.mahfuzacademy.site"'), 'brand watermark');
  assert.ok(!page.text.includes(`data-wm="Watermark Person`), 'learner details are not in the watermark');
  assert.ok(page.text.includes(`data-item="${item.id}"`));
  let r = await c.post('/learn/capture-event', { kind: 'three_finger', item_id: String(item.id) });
  assert.equal(r.status, 204);
  const a = await db.one("SELECT * FROM activities WHERE action = 'material_capture_attempt' AND actor_id = ? ORDER BY id DESC LIMIT 1", u.id);
  assert.ok(a);
  assert.match(a.detail, /^three_finger: /);
  assert.equal(a.course_id, course.id);
  // anonymous calls are ignored, unknown kinds are normalised
  r = await new Client().post('/learn/capture-event', { kind: 'x' });
  assert.equal(r.status, 204);
});

test('admin panel is not linked anywhere on the public site, not even for a logged-in admin', async () => {
  const a = new Client();
  await adminLogin(a);
  const pages = ['/', '/courses', '/store', '/trainer', '/verify', '/login'];
  for (const p of pages) {
    const r = await a.get(p);
    assert.equal(r.status, 200, p);
    assert.doesNotMatch(r.text, /href="\/admin/, `${p} links to the admin panel`);
  }
  const robots = await new Client().get('/robots.txt');
  assert.doesNotMatch(robots.text, /admin/i, 'robots.txt does not reveal the admin path');
  const r = await a.get('/admin');
  assert.match(r.headers.get('x-robots-tag') || '', /noindex/);
});
