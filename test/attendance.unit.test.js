'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const att = require('../src/attendance');
const { certEligible } = require('../src/access');
const { evaluate } = require('../src/evaluation');

test('check-in codes are 6 unambiguous characters and random', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const c = att.genCode();
    assert.match(c, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    seen.add(c);
  }
  assert.ok(seen.size > 195);
});

test('code comparison ignores case, spaces and dashes', () => {
  assert.equal(att.normCode(' ab-c 23x '), 'ABC23X');
  assert.ok(att.codeMatches('ABC23X', 'abc-23x'));
  assert.ok(!att.codeMatches('ABC23X', 'ABC23Y'));
  assert.ok(!att.codeMatches('ABC23X', ''));
  assert.ok(!att.codeMatches(null, 'ABC23X'));
  assert.ok(!att.codeMatches('ABC23X', 'ABC23XX'));
});

test('a check-in window is open only while active and before expiry', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  assert.ok(att.windowOpen({ code: 'ABC234', code_active: 1, code_expires_at: '2026-12-06T10:05:00Z' }, now));
  assert.ok(!att.windowOpen({ code: 'ABC234', code_active: 1, code_expires_at: '2026-12-06T09:59:00Z' }, now));
  assert.ok(!att.windowOpen({ code: 'ABC234', code_active: 0, code_expires_at: '2026-12-06T10:05:00Z' }, now));
  assert.ok(!att.windowOpen({ code: null, code_active: 1, code_expires_at: null }, now));
  assert.ok(att.windowOpen({ code: 'ABC234', code_active: 1, code_expires_at: null }, now), 'no expiry = open until closed');
});

test('attendance percentage counts approved classes against total classes', () => {
  assert.deepEqual(att.summary(10, 7), { total: 10, approved: 7, pct: 70 });
  assert.deepEqual(att.summary(3, 2), { total: 3, approved: 2, pct: 66 });
  assert.deepEqual(att.summary(0, 0), { total: 0, approved: 0, pct: null });
  assert.equal(att.summary(4, 9).pct, 100, 'never above 100');
});

test('certificate rules include attendance', () => {
  const base = { completion_pct: 100, total_classes: 10, attendance_min_pct: 80 };
  assert.ok(certEligible({ ...base, cert_rule: 'attendance' }, { pct: 0, attendancePct: 80 }));
  assert.ok(!certEligible({ ...base, cert_rule: 'attendance' }, { pct: 100, attendancePct: 70 }));
  // minimum attendance also applies to other rules
  assert.ok(!certEligible({ ...base, cert_rule: 'completion' }, { pct: 100, attendancePct: 50 }));
  assert.ok(certEligible({ ...base, cert_rule: 'completion' }, { pct: 100, attendancePct: 90 }));
  // without a minimum, attendance does not block
  assert.ok(certEligible({ ...base, attendance_min_pct: 0, cert_rule: 'completion' }, { pct: 100, attendancePct: 0 }));
  // attendance rule without classes is never met
  assert.ok(!certEligible({ cert_rule: 'attendance', total_classes: 0 }, { pct: 100, attendancePct: null }));
});

test('evaluation includes attendance when the course has classes', () => {
  assert.equal(evaluate({ pct: 100, quizAvg: 90, assignAvg: 80 }).score, 93, 'unchanged without attendance');
  // (100*.5 + 50*.2) / .7 = 85.7
  assert.equal(evaluate({ pct: 100, attendancePct: 50 }).score, 86);
});
