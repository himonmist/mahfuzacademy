'use strict';
/** Course player: view-only materials, assignments and quiz entry points. */
const express = require('express');
const multer = require('multer');
const { one, all, run, logActivity } = require('../src/db');
const { rateLimit } = require('../src/auth');
const access = require('../src/access');
const storage = require('../src/storage');
const util = require('../src/util');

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
    watermark: `${who.name} · ${who.email}`,
  });
});

/** Streams a material file to the player only (no public URL, no download). */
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
    if (ex && ex.file_id) await storage.deleteFile(ex.file_id);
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

module.exports = router;
