'use strict';
/**
 * Class attendance with trainer-shared check-in codes.
 *  - The trainer opens check-in for a class: a fresh random code is shown, valid until closed or expired.
 *  - Learners enter the code; the record is "pending" until the trainer approves (or rejects) it.
 *  - Attendance % = approved classes / total classes. A course can require a minimum % for the certificate.
 */
const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const CODE_LEN = 6;

function genCode() {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}
const normCode = (v) => String(v ?? '').toUpperCase().replace(/[\s-]+/g, '');

function codeMatches(expected, given) {
  if (!expected) return false;
  const a = Buffer.from(normCode(expected));
  const b = Buffer.from(normCode(given));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function windowOpen(session, now = new Date()) {
  if (!session || !session.code || !Number(session.code_active)) return false;
  return !session.code_expires_at || new Date(session.code_expires_at).getTime() > now.getTime();
}

function summary(total, approved) {
  const t = Math.max(0, Number(total) || 0);
  const a = Math.max(0, Number(approved) || 0);
  return { total: t, approved: a, pct: t ? Math.min(100, Math.floor((a / t) * 100)) : null };
}

// ---------------------------------------------------------------- database helpers
const db = () => require('./db');

/** Makes sure classes 1..total exist; removes extra classes that have no attendance records. */
async function syncSessions(courseId, total) {
  const { all, run } = db();
  const n = Math.max(0, Number(total) || 0);
  const have = new Set((await all('SELECT class_no FROM class_sessions WHERE course_id = ?', courseId)).map((r) => r.class_no));
  for (let i = 1; i <= n; i++) if (!have.has(i)) await run('INSERT INTO class_sessions (course_id, class_no, title) VALUES (?,?,?) ON CONFLICT (course_id, class_no) DO NOTHING', courseId, i, `Class ${i}`);
  await run('DELETE FROM class_sessions s WHERE s.course_id = ? AND s.class_no > ? AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = s.id)', courseId, n);
}

async function forUser(courseId, userId, totalClasses) {
  const { all } = db();
  const rows = await all(`SELECT s.id, s.class_no, s.title, s.held_on, s.code_active, s.code_expires_at, s.code IS NOT NULL AS has_code, a.status, a.submitted_at, a.note
     FROM class_sessions s LEFT JOIN attendance a ON a.session_id = s.id AND a.user_id = ? WHERE s.course_id = ? ORDER BY s.class_no`, userId, courseId);
  const approved = rows.filter((r) => r.status === 'approved').length;
  return { sessions: rows.map((r) => ({ ...r, open: windowOpen({ code: r.has_code ? 'x' : null, code_active: r.code_active, code_expires_at: r.code_expires_at }) })), ...summary(totalClasses || rows.length, approved) };
}

async function pctFor(course, userId) {
  if (!Number(course.total_classes)) return null;
  const r = await db().one("SELECT COUNT(*) AS n FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE s.course_id = ? AND a.user_id = ? AND a.status = 'approved'", course.id, userId);
  return summary(course.total_classes, r.n).pct;
}

module.exports = { ALPHABET, genCode, normCode, codeMatches, windowOpen, summary, syncSessions, forUser, pctFor };
