'use strict';
const express = require('express');
const { one, all, run, logActivity } = require('../src/db');
const { requireUser, rateLimit } = require('../src/auth');
const access = require('../src/access');
const evaluation = require('../src/evaluation');
const storage = require('../src/storage');
const certs = require('../src/certificates');
const util = require('../src/util');
const att = require('../src/attendance');

const router = express.Router();

/** Progress, evaluation and recommendations for one enrolment. */
async function tracker(userId, course) {
  const cur = await access.curriculum(course.id, { userId });
  const quizzes = cur.flat.filter((e) => e.type === 'quiz' && e.attempted);
  const graded = cur.flat.filter((e) => e.type === 'assignment' && e.submission && e.submission.status === 'graded');
  const quizAvg = quizzes.length ? Math.round(quizzes.reduce((a, q) => a + q.best, 0) / quizzes.length) : null;
  const assignAvg = graded.length ? Math.round(graded.reduce((a, x) => a + (x.submission.marks / Math.max(1, x.maxMarks)) * 100, 0) / graded.length) : null;
  const full = course.total_classes === undefined ? await one('SELECT id, total_classes, attendance_min_pct FROM courses WHERE id = ?', course.id) : course;
  const attendance = Number(full.total_classes) ? await att.forUser(course.id, userId, full.total_classes) : null;
  const ev = evaluation.evaluate({ pct: cur.progress.pct, quizAvg, assignAvg, attendancePct: attendance ? attendance.pct : null });
  const href = (e) => `/learn/${course.id}?item=${e.key}`;
  const nextItem = cur.flat.find((e) => !e.locked && !e.done && e.type === 'item');
  const next = await all(`SELECT title, slug FROM courses WHERE status = 'published' AND id <> ? AND category_id IS NOT DISTINCT FROM ?
     AND id NOT IN (SELECT course_id FROM enrollments WHERE user_id = ?) ORDER BY featured DESC, id DESC LIMIT 2`, course.id, course.category_id, userId);
  const recs = evaluation.recommend({
    nextItem: nextItem && { title: nextItem.title, href: href(nextItem) },
    failedQuizzes: quizzes.filter((q) => !q.done).map((q) => ({ title: q.title, pct: q.best, href: href(q) })),
    pendingAssignments: cur.flat.filter((e) => e.type === 'assignment' && !e.locked && !e.submission).map((a) => ({ title: a.title, due: a.due ? util.fmtDate(a.due) : null, href: href(a) })),
    nextCourses: next.map((c) => ({ title: c.title, href: `/courses/${c.slug}` })),
    pct: cur.progress.pct,
  });
  const modules = cur.sections.map((s) => {
    const req = s.entries.filter((e) => e.required);
    return { title: s.title, day: s.day_no, open: s.open, total: req.length, done: req.filter((e) => e.done).length };
  });
  return { cur, quizAvg, assignAvg, ev, recs, modules, attendance, attendanceMin: Number(full.attendance_min_pct) || 0 };
}

router.get('/me', requireUser, async (req, res) => {
  const uid = res.locals.user.id;
  const rows = await all(`SELECT e.*, c.title, c.slug, c.thumbnail, c.delivery_mode, c.after_end, c.start_date, c.venue, c.schedule_text, c.completion_pct, c.category_id, c.cert_rule
     FROM enrollments e JOIN courses c ON c.id = e.course_id WHERE e.user_id = ? AND e.status <> 'cancelled' ORDER BY e.id DESC`, uid);
  const today = util.today();
  const courses = [];
  for (const r of rows) {
    const state = access.enrollmentState(r, r, today);
    const t = r.status === 'active' ? await tracker(uid, { id: r.course_id, category_id: r.category_id }) : null;
    courses.push({ ...r, state, t });
  }
  const [certCount, libCount, announcements] = await Promise.all([
    one("SELECT COUNT(*) AS n FROM certificates WHERE user_id = ? AND status = 'active'", uid),
    one('SELECT COUNT(*) AS n FROM library WHERE user_id = ?', uid),
    all(`SELECT a.*, c.title AS course_title FROM announcements a JOIN enrollments e ON e.course_id = a.course_id AND e.user_id = ? AND e.status = 'active'
         JOIN courses c ON c.id = a.course_id ORDER BY a.id DESC LIMIT 5`, uid),
  ]);
  // Course-level quizzes (exams) the learner has not finished: shown at the top so nobody has to scroll for them.
  const exams = await all(`SELECT q.id, q.title, q.course_id, q.is_open, q.time_limit_min, c.title AS course_title FROM quizzes q
       JOIN courses c ON c.id = q.course_id JOIN enrollments e ON e.course_id = q.course_id AND e.user_id = ? AND e.status = 'active'
      WHERE q.module_id IS NULL AND q.published = 1
        AND (q.max_attempts = 0 OR (SELECT COUNT(*) FROM quiz_attempts a WHERE a.quiz_id = q.id AND a.user_id = ? AND a.status NOT IN ('voided', 'in_progress')) < q.max_attempts)
      ORDER BY q.is_open DESC, q.id`, uid, uid);
  res.render('student/dashboard', { title: 'My learning · MahfuzAcademy', courses, certCount: certCount.n, libCount: libCount.n, announcements, exams });
});

router.get('/me/progress/:cid', requireUser, async (req, res, next) => {
  const course = await one('SELECT * FROM courses WHERE id = ?', Number(req.params.cid));
  const e = course && (await access.enrollmentFor(res.locals.user.id, course.id));
  if (!e || e.status !== 'active') return next();
  const t = await tracker(res.locals.user.id, course);
  const cert = await one('SELECT uid, status FROM certificates WHERE course_id = ? AND user_id = ?', course.id, res.locals.user.id);
  res.render('student/progress', { title: `Progress · ${course.title}`, course, e, t, cert, state: access.enrollmentState(e, course, util.today()) });
});

router.get('/me/orders', requireUser, async (req, res) => {
  res.render('student/orders', { title: 'My orders', orders: await all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC', res.locals.user.id) });
});

router.get('/me/certificates', requireUser, async (req, res) => {
  const list = await all(`SELECT ce.*, c.title FROM certificates ce JOIN courses c ON c.id = ce.course_id WHERE ce.user_id = ? ORDER BY ce.id DESC`, res.locals.user.id);
  res.render('student/certificates', { title: 'My certificates', list });
});

router.get('/me/certificates/:uid.pdf', requireUser, async (req, res, next) => {
  const c = await one('SELECT * FROM certificates WHERE uid = ? AND user_id = ?', String(req.params.uid), res.locals.user.id);
  if (!c) return next();
  const pdf = await certs.certificatePdf(c);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="Certificate-${c.uid}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
});

router.get('/me/library', requireUser, async (req, res) => {
  const items = await all('SELECT p.* FROM library l JOIN products p ON p.id = l.product_id WHERE l.user_id = ? ORDER BY l.granted_at DESC', res.locals.user.id);
  res.render('student/library', { title: 'My library', items });
});

router.get('/me/wishlist', requireUser, async (req, res) => {
  const courses = await all(`SELECT c.id, c.title, c.slug, c.thumbnail, c.price, c.sale_price, c.delivery_mode FROM wishlist w JOIN courses c ON c.id = w.course_id WHERE w.user_id = ? AND c.status = 'published' ORDER BY w.created_at DESC`, res.locals.user.id);
  res.render('student/wishlist', { title: 'My wishlist', courses });
});

router.post('/wishlist/:cid', requireUser, async (req, res) => {
  const c = await one("SELECT id, slug FROM courses WHERE id = ? AND status = 'published'", Number(req.params.cid));
  if (!c) return res.redirect('/courses');
  const r = await run('DELETE FROM wishlist WHERE user_id = ? AND course_id = ?', res.locals.user.id, c.id);
  if (!r.changes) await run('INSERT INTO wishlist (user_id, course_id) VALUES (?,?) ON CONFLICT DO NOTHING', res.locals.user.id, c.id);
  res.redirect(util.safeRedirect(req.body.back, `/courses/${c.slug}`));
});

router.post('/courses/:cid/review', requireUser, rateLimit({ max: 20 }), async (req, res) => {
  const c = await one('SELECT id, slug FROM courses WHERE id = ?', Number(req.params.cid));
  if (!c) return res.redirect('/courses');
  const e = await access.enrollmentFor(res.locals.user.id, c.id);
  if (!e || e.status !== 'active') { req.flash('error', 'Only enrolled learners can review this course.'); return res.redirect(`/courses/${c.slug}`); }
  const rating = util.clamp(util.int(req.body.rating, 5), 1, 5);
  const comment = util.str(req.body.comment, 1500);
  await run(`INSERT INTO reviews (course_id, user_id, rating, comment) VALUES (?,?,?,?)
    ON CONFLICT (course_id, user_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment, created_at = now()`, c.id, res.locals.user.id, rating, comment);
  req.flash('success', 'Thanks for your review!');
  res.redirect(`/courses/${c.slug}#reviews`);
});

// ---- eBook / material reader (view only) -------------------------------------------------------------
async function owned(req, res, pid) {
  if (res.locals.admin && !res.locals.user) return one('SELECT * FROM products WHERE id = ?', pid);
  if (!res.locals.user) return null;
  return one('SELECT p.* FROM products p JOIN library l ON l.product_id = p.id AND l.user_id = ? WHERE p.id = ?', res.locals.user.id, pid);
}

router.get('/read/:pid', async (req, res, next) => {
  if (!res.locals.user && !res.locals.admin) { req.session.returnTo = req.originalUrl; return res.redirect('/login'); }
  const p = await owned(req, res, Number(req.params.pid));
  if (!p) { req.flash('error', 'Buy this item to read it.'); return res.redirect('/store'); }
  const file = p.file_id ? await storage.fileMeta(p.file_id) : null;
  if (res.locals.user) await logActivity({ actorType: 'user', actorId: res.locals.user.id, actorLabel: res.locals.user.email, action: 'ebook_open', detail: p.title, ip: req.ip });
  const who = res.locals.user || res.locals.admin;
  res.render('reader', { title: `${p.title} · Reader`, p, file, watermark: util.watermark(who) });
});

router.get('/read/media/:pid', async (req, res) => {
  if (req.get('sec-fetch-dest') === 'document' || req.get('sec-fetch-site') === 'cross-site') return res.status(403).type('text').send('This file can only be viewed inside the MahfuzAcademy reader.');
  const p = await owned(req, res, Number(req.params.pid));
  if (!p || !p.file_id) return res.status(403).end();
  const f = await storage.fileMeta(p.file_id);
  if (!f) return res.status(404).end();
  await storage.streamFile(f, req, res);
});

module.exports = router;
