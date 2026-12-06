'use strict';
/** Unit tests for pure business rules (written before the implementation: TDD). */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const pricing = require('../src/pricing');
const access = require('../src/access');
const qe = require('../src/quiz-engine');
const pay = require('../src/payments');
const evalr = require('../src/evaluation');
const storage = require('../src/storage');
const util = require('../src/util');

// ---------------- pricing & coupons ----------------
test('effective price uses a lower sale price only', () => {
  assert.equal(pricing.effectivePrice({ price: 5000, sale_price: 3500 }), 3500);
  assert.equal(pricing.effectivePrice({ price: 5000, sale_price: null }), 5000);
  assert.equal(pricing.effectivePrice({ price: 5000, sale_price: 6000 }), 5000);
  assert.equal(pricing.effectivePrice({ price: 0, sale_price: null }), 0);
});

test('coupon: percent, fixed amount, scope, expiry, usage limit, never below zero', () => {
  const t = '2026-12-06';
  const item = { type: 'course', id: 7, price: 4000 };
  assert.deepEqual(pricing.applyCoupon({ code: 'A', pct_off: 25, amount_off: 0, applies_to: 'all', active: 1, used: 0 }, item, t), { ok: true, discount: 1000, amount: 3000 });
  assert.deepEqual(pricing.applyCoupon({ code: 'B', pct_off: 0, amount_off: 500, applies_to: 'course', target_id: 7, active: 1, used: 0 }, item, t), { ok: true, discount: 500, amount: 3500 });
  assert.equal(pricing.applyCoupon({ pct_off: 0, amount_off: 9999, applies_to: 'all', active: 1, used: 0 }, item, t).amount, 0);
  assert.equal(pricing.applyCoupon({ pct_off: 10, applies_to: 'course', target_id: 8, active: 1, used: 0 }, item, t).ok, false);
  assert.equal(pricing.applyCoupon({ pct_off: 10, applies_to: 'product', active: 1, used: 0 }, item, t).ok, false);
  assert.equal(pricing.applyCoupon({ pct_off: 10, applies_to: 'all', active: 1, used: 0, expires_at: '2026-12-05' }, item, t).ok, false);
  assert.equal(pricing.applyCoupon({ pct_off: 10, applies_to: 'all', active: 1, used: 5, max_uses: 5 }, item, t).ok, false);
  assert.equal(pricing.applyCoupon({ pct_off: 10, applies_to: 'all', active: 0, used: 0 }, item, t).ok, false);
  assert.equal(pricing.applyCoupon(null, item, t).ok, false);
});

test('normalised coupon codes', () => {
  assert.equal(pricing.normCode(' eid-25 '), 'EID-25');
  assert.equal(pricing.normCode('<script>'), 'SCRIPT');
});

// ---------------- access rules ----------------
test('module opens when admin opened it and its release date has come', () => {
  assert.equal(access.moduleOpen({ is_open: 1, release_at: null }, '2026-12-06'), true);
  assert.equal(access.moduleOpen({ is_open: 1, release_at: '2026-12-06' }, '2026-12-06'), true);
  assert.equal(access.moduleOpen({ is_open: 1, release_at: '2026-12-07' }, '2026-12-06'), false);
  assert.equal(access.moduleOpen({ is_open: 0, release_at: null }, '2026-12-06'), false);
});

test('enrollment state: active, pending, expired -> view only or locked', () => {
  const c = { after_end: 'view_only' };
  assert.equal(access.enrollmentState(null, c, '2026-12-06'), 'none');
  assert.equal(access.enrollmentState({ status: 'pending' }, c, '2026-12-06'), 'pending');
  assert.equal(access.enrollmentState({ status: 'cancelled' }, c, '2026-12-06'), 'none');
  assert.equal(access.enrollmentState({ status: 'active', expires_at: null }, c, '2026-12-06'), 'active');
  assert.equal(access.enrollmentState({ status: 'active', expires_at: '2026-12-06' }, c, '2026-12-06'), 'active');
  assert.equal(access.enrollmentState({ status: 'active', expires_at: '2026-12-05' }, c, '2026-12-06'), 'view_only');
  assert.equal(access.enrollmentState({ status: 'active', expires_at: '2026-12-05' }, { after_end: 'locked' }, '2026-12-06'), 'expired');
});

test('access expiry: access_days from enrolment, or open-ended', () => {
  assert.equal(access.expiryFor({ access_days: 60 }, '2026-12-06'), '2027-02-04');
  assert.equal(access.expiryFor({ access_days: null }, '2026-12-06'), null);
  assert.equal(access.expiryFor({ access_days: 0 }, '2026-12-06'), null);
});

test('progress counts required items, passed required quizzes and passed assignments', () => {
  const p = access.computeProgress({
    items: [{ id: 1, required: 1 }, { id: 2, required: 1 }, { id: 3, required: 0 }],
    quizzes: [{ id: 10, required: 1 }, { id: 11, required: 0 }],
    assignments: [{ id: 20, required: 1, pass_marks: 5 }, { id: 21, required: 1, pass_marks: 0 }],
    doneItems: new Set([1, 3]),
    passedQuizzes: new Set([10, 11]),
    submissions: new Map([[20, { status: 'graded', marks: 4 }], [21, { status: 'submitted', marks: null }]]),
  });
  // required: items 1,2 ; quiz 10 ; assignments 20,21 => 5 total ; done: item1, quiz10, a21 (no pass mark) => 3
  assert.deepEqual(p, { total: 5, completed: 3, pct: 60 });
  assert.deepEqual(access.computeProgress({ items: [], quizzes: [], assignments: [], doneItems: new Set(), passedQuizzes: new Set(), submissions: new Map() }), { total: 0, completed: 0, pct: 0 });
});

test('certificate eligibility follows the admin rule', () => {
  const s = (pct, final) => ({ pct, finalPassed: final });
  assert.equal(access.certEligible({ cert_rule: 'none', completion_pct: 100 }, s(100, true)), false);
  assert.equal(access.certEligible({ cert_rule: 'completion', completion_pct: 80 }, s(80, false)), true);
  assert.equal(access.certEligible({ cert_rule: 'completion', completion_pct: 100 }, s(99, true)), false);
  assert.equal(access.certEligible({ cert_rule: 'final_quiz', completion_pct: 100 }, s(10, true)), true);
  assert.equal(access.certEligible({ cert_rule: 'final_quiz', completion_pct: 100 }, s(100, false)), false);
  assert.equal(access.certEligible({ cert_rule: 'both', completion_pct: 100 }, s(100, true)), true);
  assert.equal(access.certEligible({ cert_rule: 'both', completion_pct: 100 }, s(100, false)), false);
});

// ---------------- quiz engine ----------------
const QS = [
  { id: 1, options: ['a', 'b', 'c', 'd'], correct: 2, points: 1 },
  { id: 2, options: ['x', 'y'], correct: 0, points: 2 },
  { id: 3, options: ['p', 'q', 'r'], correct: 1, points: 1 },
];
test('layout shuffles question and option order and can draw a subset', () => {
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const l = qe.buildLayout(QS, { perAttempt: null, shuffle: true, rnd });
  assert.equal(l.length, 3);
  assert.deepEqual(l.map((x) => x.q).sort(), [1, 2, 3]);
  for (const x of l) assert.deepEqual(x.o.slice().sort(), [...Array(QS.find((q) => q.id === x.q).options.length).keys()]);
  assert.equal(qe.buildLayout(QS, { perAttempt: 2, shuffle: true, rnd }).length, 2);
  assert.deepEqual(qe.buildLayout(QS, { shuffle: false }).map((x) => x.q), [1, 2, 3]);
});

test('grading maps displayed option positions back to the real options', () => {
  const layout = [{ q: 1, o: [3, 2, 1, 0] }, { q: 2, o: [1, 0] }, { q: 3, o: [0, 1, 2] }];
  // q1 correct=2 is displayed at position 1; q2 correct=0 displayed at position 1; q3 answered wrong
  const g = qe.grade(layout, { 1: 1, 2: 1, 3: 0 }, new Map(QS.map((q) => [q.id, q])));
  assert.deepEqual({ score: g.score, total: g.total, pct: g.pct }, { score: 3, total: 4, pct: 75 });
  const g2 = qe.grade(layout, {}, new Map(QS.map((q) => [q.id, q])));
  assert.equal(g2.score, 0);
});

test('only valid answer positions are accepted', () => {
  const layout = [{ q: 1, o: [0, 1, 2, 3] }];
  assert.equal(qe.cleanAnswer(layout, 1, '2'), 2);
  assert.equal(qe.cleanAnswer(layout, 1, '9'), null);
  assert.equal(qe.cleanAnswer(layout, 1, '-1'), null);
  assert.equal(qe.cleanAnswer(layout, 99, '0'), null);
  assert.equal(qe.cleanAnswer(layout, 1, 'abc'), null);
});

test('violation kinds are whitelisted', () => {
  assert.equal(qe.violationKind('tab_hidden'), 'tab_hidden');
  assert.equal(qe.violationKind('fullscreen_exit'), 'fullscreen_exit');
  assert.equal(qe.violationKind('<img>'), null);
});

// ---------------- SSLCommerz validation ----------------
test('payment validation requires VALID status, same tran_id, amount and currency', () => {
  const order = { tran_id: 'MA-1', amount: 2500, currency: 'BDT', status: 'pending' };
  assert.equal(pay.checkValidation({ status: 'VALID', tran_id: 'MA-1', amount: '2500.00', currency: 'BDT', val_id: 'v' }, order).ok, true);
  assert.equal(pay.checkValidation({ status: 'VALIDATED', tran_id: 'MA-1', amount: '2500', currency: 'BDT', val_id: 'v' }, order).ok, true);
  assert.equal(pay.checkValidation({ status: 'FAILED', tran_id: 'MA-1', amount: '2500', currency: 'BDT' }, order).ok, false);
  assert.equal(pay.checkValidation({ status: 'VALID', tran_id: 'MA-2', amount: '2500', currency: 'BDT' }, order).ok, false);
  assert.equal(pay.checkValidation({ status: 'VALID', tran_id: 'MA-1', amount: '25.00', currency: 'BDT' }, order).ok, false);
  assert.equal(pay.checkValidation({ status: 'VALID', tran_id: 'MA-1', amount: '2500', currency: 'USD' }, order).ok, false);
  assert.equal(pay.checkValidation({ status: 'VALID', tran_id: 'MA-1', amount: '2500', currency: 'BDT', risk_level: '1' }, order).ok, false);
  assert.equal(pay.checkValidation(null, order).ok, false);
});

test('manual mobile-banking transaction IDs are validated', () => {
  assert.equal(pay.cleanTrx(' 8n7a6b5c4d '), '8N7A6B5C4D');
  assert.equal(pay.cleanTrx('ab'), null);
  assert.equal(pay.cleanTrx('<script>alert(1)</script>'), null);
});

// ---------------- evaluation & recommendations ----------------
test('evaluation blends completion, quiz and assignment results into a band', () => {
  const e = evalr.evaluate({ pct: 100, quizAvg: 90, assignAvg: 80 });
  assert.equal(e.score, 93); // 0.5*100 + 0.3*90 + 0.2*80
  assert.equal(e.band, 'Excellent');
  assert.equal(evalr.evaluate({ pct: 40, quizAvg: null, assignAvg: null }).score, 40);
  assert.equal(evalr.evaluate({ pct: 40, quizAvg: null, assignAvg: null }).band, 'Needs attention');
});

test('recommendations point to unfinished work first, then next courses', () => {
  const r = evalr.recommend({
    nextItem: { title: 'Lesson 3', href: '/learn/1?item=i3' },
    failedQuizzes: [{ title: 'Module 2 quiz', href: '/learn/1?item=q2', pct: 40 }],
    pendingAssignments: [{ title: 'Day 2 task', href: '/learn/1?item=a5' }],
    nextCourses: [{ title: 'Advanced AI', href: '/courses/advanced-ai' }],
    pct: 50,
  });
  assert.equal(r[0].kind, 'continue');
  assert.ok(r.some((x) => x.kind === 'retake'));
  assert.ok(r.some((x) => x.kind === 'assignment'));
  assert.equal(r[r.length - 1].kind, 'next_course');
});

// ---------------- file checks ----------------
test('uploads are identified by their real content (magic bytes)', () => {
  assert.equal(storage.sniffKind(Buffer.from('%PDF-1.7\n....')), 'pdf');
  assert.equal(storage.sniffKind(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(8)])), 'video');
  assert.equal(storage.sniffKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), 'image');
  assert.equal(storage.sniffKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image');
  assert.equal(storage.sniffKind(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(30), Buffer.from('word/document.xml')])), 'docx');
  assert.equal(storage.sniffKind(Buffer.from('<html><script>alert(1)</script></html>')), null);
  assert.equal(storage.sniffKind(Buffer.from('MZ\x90\x00 executable.....')), null);
});

test('docx HTML is sanitised before display', () => {
  const dirty = '<p onclick="x()">Hi</p><a href="javascript:alert(1)">x</a><script>bad()</script><img src="data:image/png;base64,AAA"><iframe src="//evil"></iframe>';
  const clean = storage.sanitizeHtml(dirty);
  assert.ok(!/onclick|javascript:|<script|<iframe/i.test(clean));
  assert.ok(clean.includes('<p>Hi</p>'));
  assert.ok(clean.includes('data:image/png'));
});

test('embed URLs are limited to known video hosts', () => {
  assert.equal(storage.embedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&modestbranding=1');
  assert.equal(storage.embedUrl('https://youtu.be/dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&modestbranding=1');
  assert.equal(storage.embedUrl('https://vimeo.com/123456'), 'https://player.vimeo.com/video/123456?dnt=1');
  assert.equal(storage.embedUrl('javascript:alert(1)'), null);
  assert.equal(storage.embedUrl('https://evil.example/x'), null);
});

// ---------------- util ----------------
test('util: money, phone, redirects, dates', () => {
  assert.equal(util.money(0), 'Free');
  assert.equal(util.money(125000), '৳1,25,000');
  assert.equal(util.normPhone('+8801716510858'), '01716510858');
  assert.equal(util.normPhone(''), '');
  assert.equal(util.normPhone('12345'), null);
  assert.equal(util.safeRedirect('//evil.com'), '/me');
  assert.equal(util.safeRedirect('/\\evil.com'), '/me');
  assert.equal(util.safeRedirect('/learn/3'), '/learn/3');
  assert.equal(util.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(util.isEmail('a@b.co'), true);
  assert.equal(util.isEmail('a@b'), false);
});
