'use strict';
/** Course player: view-only materials, assignments and quiz entry points. */
const express = require('express');
const multer = require('multer');
const { one, all, run, logActivity } = require('../src/db');
const { rateLimit } = require('../src/auth');
const access = require('../src/access');
const storage = require('../src/storage');
const util = require('../src/util');
const att = require('../src/attendance');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: Math.min(storage.MAX_MB, 20) * 1024 * 1024, files: 1, fields: 20 } });

function deny(req, res, v) {
  if (v.login) {
    req.session.returnTo = req.originalUrl;
    req.flash('info', 'Please log in to open your course.');
    return res.redirect('/login');
  }
  if (v.course && (v.state === 'none' || v.state === 'pending')) {
    req.flash('info', v.state === 'pending' ? 'Your payment is being verified. Access opens once it is confirmed.' : 'Enroll in this course to open its content.');
    return res.redirect(`/courses/${v.course.slug}`);
  }
  if (v.state === 'expired') { req.flash('error', 'Your access to this course has ended.'); return res.redirect('/me'); }
  req.flash('error', v.error || 'Not available.');
  return res.redirect('/me');
}
const canView = (v) => !v.error && !v.login && (v.preview || v.state === 'active' || v.state === 'view_only');

router.get('/learn/:cid', async (req, res) => {
  const v = await access.courseAccess(res.locals, Number(req.params.cid));
  if (!canView(v)) return deny(req, res, v);
  const { course } = v;
  const uid = v.preview ? null : res.locals.user.id;
  const cur = await access.curriculum(course.id, { userId: uid, preview: v.preview });
  const flat = cur.flat;
  let idx = flat.findIndex((e) => e.key === req.query.item);
  if (idx < 0) idx = Math.max(0, flat.findIndex((e) => !e.done && !e.locked));
  const entry = flat[idx] || null;
  const data = {};
  if (entry && !entry.locked) {
    if (entry.type === 'item') {
      data.item = await one('SELECT * FROM items WHERE id = ?', entry.id);
      data.file = data.item.file_id ? await storage.fileMeta(data.item.file_id) : null;
      data.embed = storage.embedUrl(data.item.url);
      data.bodyHtml = storage.lessonHtml(data.item.body);
    } else if (entry.type === 'assignment') {
      data.assignment = await one('SELECT * FROM assignments WHERE id = ?', entry.id);
      data.submission = uid ? await one('SELECT * FROM submissions WHERE assignment_id = ? AND user_id = ?', entry.id, uid) : null;
    } else {
      data.quiz = await one('SELECT * FROM quizzes WHERE id = ?', entry.id);
      data.qcount = (await one('SELECT COUNT(*) AS n FROM quiz_questions WHERE quiz_id = ?', entry.id)).n;
      data.attempts = uid ? await all("SELECT id, token, status, score, total, pct, passed, violations, started_at, submitted_at, end_reason FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? ORDER BY id DESC", entry.id, uid) : [];
    }
    if (uid) await logActivity({ actorType: 'user', actorId: uid, actorLabel: res.locals.user.email, action: 'course_view', detail: `${entry.type}: ${entry.title}`, courseId: course.id, ip: req.ip });
  }
  const who = v.preview ? res.locals.admin : res.locals.user;
  res.render('learn/player', {
    title: `${entry ? entry.title + ' · ' : ''}${course.title}`,
    course, cur, entry, idx, prev: flat[idx - 1] || null, next: flat[idx + 1] || null, ...data,
    preview: Boolean(v.preview), state: v.state, enrollment: v.enrollment || null,
    watermark: util.watermark(who),
  });
});

/** Streams a material file to the player only (no public URL, no download). */
/** A learner tried to capture view-only material (Print Screen key, 3-finger screenshot gesture). Logged for the admin. */
router.post('/learn/capture-event', rateLimit({ max: 30 }), async (req, res) => {
  const u = res.locals.user;
  if (!u) return res.status(204).end();
  const kind = ['printscreen', 'three_finger', 'devtools'].includes(req.body.kind) ? req.body.kind : 'other';
  const item = await one('SELECT id, title, course_id FROM items WHERE id = ?', util.int(req.body.item_id, 0));
  await logActivity({ actorType: 'user', actorId: u.id, actorLabel: u.email, action: 'material_capture_attempt', detail: `${kind}${item ? `: ${item.title}` : ''}`, courseId: item ? item.course_id : null, ip: req.ip });
  res.status(204).end();
});

router.get('/learn/media/:id', async (req, res) => {
  if (req.get('sec-fetch-dest') === 'document' || req.get('sec-fetch-site') === 'cross-site') {
    return res.status(403).type('text').send('This material can only be viewed inside the MahfuzAcademy course player.');
  }
  const item = await one('SELECT i.*, c.status AS course_status FROM items i JOIN courses c ON c.id = i.course_id WHERE i.id = ?', Number(req.params.id));
  if (!item || !item.file_id) return res.status(404).end();
  let ok = false;
  if (res.locals.admin) ok = true;
  else if (Number(item.is_preview) && Number(item.published) && item.course_status === 'published') ok = true;
  else if (res.locals.user && Number(item.published)) {
    const v = await access.courseAccess(res.locals, item.course_id);
    if (v.state === 'active' || v.state === 'view_only') {
      const m = item.module_id ? await one('SELECT * FROM modules WHERE id = ?', item.module_id) : null;
      ok = !m || access.moduleOpen(m, util.today());
    }
  }
  if (!ok) return res.status(res.locals.user ? 403 : 401).end();
  const f = await storage.fileMeta(item.file_id);
  if (!f) return res.status(404).end();
  await storage.streamFile(f, req, res);
});

router.post('/learn/progress', async (req, res) => {
  if (!res.locals.user) return res.status(401).json({ error: 'login' });
  const item = await one('SELECT id, course_id, module_id, title FROM items WHERE id = ? AND published = 1', util.int(req.body.item_id));
  if (!item) return res.status(404).json({ error: 'not found' });
  const v = await access.courseAccess(res.locals, item.course_id);
  if (v.state !== 'active') return res.status(403).json({ error: v.state === 'view_only' ? 'This course is in view-only mode.' : 'No access.' });
  if (item.module_id) {
    const m = await one('SELECT * FROM modules WHERE id = ?', item.module_id);
    if (!access.moduleOpen(m, util.today())) return res.status(403).json({ error: 'This module is not open yet.' });
  }
  const uid = res.locals.user.id;
  if (req.body.done === '0') await run('DELETE FROM item_progress WHERE user_id = ? AND item_id = ?', uid, item.id);
  else await run('INSERT INTO item_progress (user_id, item_id) VALUES (?,?) ON CONFLICT DO NOTHING', uid, item.id);
  const s = await access.syncCompletion(uid, item.course_id);
  const out = { ok: true, pct: s.progress.pct, completed: s.progress.completed, total: s.progress.total, cert: s.cert && s.cert.created ? s.cert.cert.uid : null };
  if (/json/.test(req.get('accept') || '')) return res.json(out);
  res.redirect(`/learn/${item.course_id}?item=i${item.id}`);
});

router.post('/learn/assignment/:id', rateLimit({ max: 30 }), upload.single('file'), async (req, res) => {
  if (!res.locals.user) return res.redirect('/login');
  const a = await one('SELECT * FROM assignments WHERE id = ? AND published = 1', Number(req.params.id));
  if (!a) return res.redirect('/me');
  const back = `/learn/${a.course_id}?item=a${a.id}`;
  const v = await access.courseAccess(res.locals, a.course_id);
  if (v.state !== 'active') { req.flash('error', v.state === 'view_only' ? 'This course is in view-only mode: submissions are closed.' : 'No access.'); return res.redirect(back); }
  if (a.module_id && !access.moduleOpen(await one('SELECT * FROM modules WHERE id = ?', a.module_id), util.today())) { req.flash('error', 'This module is not open yet.'); return res.redirect(back); }
  const uid = res.locals.user.id;
  const ex = await one('SELECT * FROM submissions WHERE assignment_id = ? AND user_id = ?', a.id, uid);
  if (ex && (ex.status === 'graded' || !a.allow_resubmit) && ex.status !== 'returned') { req.flash('error', 'This assignment was already submitted.'); return res.redirect(back); }
  const text = util.str(req.body.text_answer, 20000);
  let fileId = ex ? ex.file_id : null;
  if (req.file) {
    if (!a.allow_file) { req.flash('error', 'File uploads are not accepted for this assignment.'); return res.redirect(back); }
    const r = await storage.saveFile(req.file.buffer, req.file.originalname, { allowed: ['pdf', 'docx', 'image'], scope: 'submission', ownerUserId: uid });
    if (r.error) { req.flash('error', r.error); return res.redirect(back); }
    // the earlier file is kept: the previous version of the submission stays in data_archive and points to it
    fileId = r.id;
  }
  if (!text && !fileId) { req.flash('error', 'Write your answer or attach a file.'); return res.redirect(back); }
  await run(`INSERT INTO submissions (assignment_id, user_id, text_answer, file_id, status) VALUES (?,?,?,?, 'submitted')
     ON CONFLICT (assignment_id, user_id) DO UPDATE SET text_answer = EXCLUDED.text_answer, file_id = EXCLUDED.file_id, status = 'submitted', marks = NULL, submitted_at = now(), graded_at = NULL`,
    a.id, uid, text || null, fileId);
  await logActivity({ actorType: 'user', actorId: uid, actorLabel: res.locals.user.email, action: 'assignment_submit', detail: a.title, courseId: a.course_id, ip: req.ip });
  await access.syncCompletion(uid, a.course_id);
  req.flash('success', 'Assignment submitted. You will be notified when it is marked.');
  res.redirect(back);
});

/** A submission file: only its owner or an admin may view it. */
router.get('/learn/submission/:id/file', async (req, res) => {
  const s = await one('SELECT * FROM submissions WHERE id = ?', Number(req.params.id));
  if (!s || !s.file_id) return res.status(404).end();
  if (!res.locals.admin && !(res.locals.user && res.locals.user.id === s.user_id)) return res.status(403).end();
  const f = await storage.fileMeta(s.file_id);
  if (!f) return res.status(404).end();
  await storage.streamFile(f, req, res, { download: f.kind === 'docx' });
});

// ---- class attendance: check in with the code the trainer shares, then the trainer approves ------------
router.get('/learn/:cid/attendance', async (req, res) => {
  const v = await access.courseAccess(res.locals, Number(req.params.cid));
  if (!canView(v) || v.preview) return deny(req, res, v.preview ? { error: 'Open attendance from Admin → Course → Attendance.' } : v);
  if (!Number(v.course.total_classes)) { req.flash('info', 'This course does not track class attendance.'); return res.redirect(`/learn/${v.course.id}`); }
  const a = await att.forUser(v.course.id, res.locals.user.id, v.course.total_classes);
  res.render('learn/attendance', { title: `Attendance · ${v.course.title}`, course: v.course, a, state: v.state });
});
router.post('/learn/:cid/attendance', rateLimit({ max: 20 }), async (req, res) => {
  const v = await access.courseAccess(res.locals, Number(req.params.cid));
  if (!res.locals.user || !v.course) return res.redirect('/login');
  const back = `/learn/${v.course.id}/attendance`;
  if (v.state !== 'active') { req.flash('error', v.state === 'view_only' ? 'This course is in view-only mode.' : 'Enroll in this course first.'); return res.redirect(v.state === 'view_only' ? back : `/courses/${v.course.slug}`); }
  const uid = res.locals.user.id;
  const fails = (await one("SELECT COUNT(*) AS n FROM activities WHERE actor_type = 'user' AND actor_id = ? AND action = 'attendance_bad_code' AND created_at > now() - interval '15 minutes'", uid)).n;
  if (fails >= 8) { req.flash('error', 'Too many wrong codes. Please wait 15 minutes, or ask your trainer to mark you present.'); return res.redirect(back); }
  const code = att.normCode(req.body.code).slice(0, 20);
  const open = await all('SELECT * FROM class_sessions WHERE course_id = ? AND code_active = 1 AND code IS NOT NULL', v.course.id);
  const s = open.find((x) => att.windowOpen(x) && att.codeMatches(x.code, code));
  if (!s) {
    await logActivity({ actorType: 'user', actorId: uid, actorLabel: res.locals.user.email, action: 'attendance_bad_code', detail: code ? 'wrong or expired code' : 'empty', courseId: v.course.id, ip: req.ip });
    req.flash('error', 'That code is not valid or check-in has closed. Check the code with your trainer.');
    return res.redirect(back);
  }
  const ex = await one('SELECT * FROM attendance WHERE session_id = ? AND user_id = ?', s.id, uid);
  if (ex && ex.status === 'approved') { req.flash('success', `You are already marked present for class ${s.class_no}.`); return res.redirect(back); }
  if (ex && ex.status === 'pending') { req.flash('info', `Your check-in for class ${s.class_no} is waiting for the trainer's approval.`); return res.redirect(back); }
  await run(`INSERT INTO attendance (session_id, user_id, status, source, ip) VALUES (?,?, 'pending', 'code', ?)
    ON CONFLICT (session_id, user_id) DO UPDATE SET status = 'pending', submitted_at = now(), decided_at = NULL, note = NULL, ip = EXCLUDED.ip`, s.id, uid, req.ip);
  await logActivity({ actorType: 'user', actorId: uid, actorLabel: res.locals.user.email, action: 'attendance_checkin', detail: `Class ${s.class_no}`, courseId: v.course.id, ip: req.ip });
  req.flash('success', `Checked in for class ${s.class_no}: ${s.title}. Your trainer will approve it.`);
  res.redirect(back);
});

module.exports = router;
