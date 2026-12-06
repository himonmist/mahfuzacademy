'use strict';
const express = require('express');
const { one, all } = require('../src/db');
const catalog = require('../src/catalog');
const access = require('../src/access');
const storage = require('../src/storage');
const certs = require('../src/certificates');
const util = require('../src/util');

const router = express.Router();

router.get('/', async (req, res) => {
  const [featured, cats, upcoming, books, stats, reviews] = await Promise.all([
    catalog.listCourses({ limit: 8 }),
    catalog.categories(),
    all(`SELECT id, title, slug, delivery_mode, start_date, venue, thumbnail FROM courses WHERE status = 'published' AND delivery_mode <> 'online' AND start_date >= ? ORDER BY start_date LIMIT 4`, util.today()),
    catalog.products({ limit: 4 }),
    one(`SELECT (SELECT COUNT(*) FROM courses WHERE status = 'published') AS courses, (SELECT COUNT(*) FROM users) AS learners, (SELECT COUNT(*) FROM certificates) AS certs`),
    all(`SELECT r.rating, r.comment, u.name, c.title FROM reviews r JOIN users u ON u.id = r.user_id JOIN courses c ON c.id = r.course_id WHERE r.status = 'visible' AND r.rating >= 4 AND length(coalesce(r.comment,'')) > 20 ORDER BY r.id DESC LIMIT 6`),
  ]);
  res.render('home', { featured, cats, upcoming, books, stats, reviews });
});

router.get('/courses', async (req, res) => {
  const f = { q: util.str(req.query.q, 60), cat: util.str(req.query.cat, 60), mode: req.query.mode, price: req.query.price, level: req.query.level, sort: req.query.sort };
  const [courses, cats] = await Promise.all([catalog.listCourses(f), catalog.categories()]);
  res.render('courses', { title: 'All courses · MahfuzAcademy', courses, cats, f });
});

router.get('/courses/:slug', async (req, res, next) => {
  const course = await catalog.courseBySlug(String(req.params.slug));
  if (!course || (course.status !== 'published' && !res.locals.admin)) return next();
  const user = res.locals.user;
  const [cur, reviews, seats, enrollment, wished, related, books, announcements, sponsors] = await Promise.all([
    access.curriculum(course.id, { preview: false }),
    all(`SELECT r.*, u.name FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.course_id = ? AND r.status = 'visible' ORDER BY r.id DESC LIMIT 20`, course.id),
    catalog.seatsLeft(course),
    user ? access.enrollmentFor(user.id, course.id) : null,
    user ? one('SELECT 1 AS x FROM wishlist WHERE user_id = ? AND course_id = ?', user.id, course.id) : null,
    all(`SELECT id, title, slug, thumbnail, price, sale_price FROM courses WHERE status = 'published' AND id <> ? AND category_id IS NOT DISTINCT FROM ? ORDER BY featured DESC, id DESC LIMIT 3`, course.id, course.category_id),
    all(`SELECT id, title, slug, cover, price, sale_price, kind FROM products WHERE status = 'published' AND course_id = ?`, course.id),
    all('SELECT * FROM announcements WHERE course_id = ? ORDER BY id DESC LIMIT 3', course.id),
    all('SELECT name, logo_id FROM course_sponsors WHERE course_id = ? ORDER BY position, id', course.id),
  ]);
  const state = access.enrollmentState(enrollment, course, util.today());
  const myReview = user ? reviews.find((r) => r.user_id === user.id) : null;
  res.render('course', { title: `${course.title} · MahfuzAcademy`, metaDesc: course.subtitle || course.title, course, cur, reviews, seats, state, wished: Boolean(wished), related, books, announcements, sponsors, myReview, embed: storage.embedUrl(course.promo_video_url) });
});

/** Free preview lessons, open to everyone. */
router.get('/preview/:id', async (req, res, next) => {
  const item = await one(`SELECT i.*, c.title AS course_title, c.slug AS course_slug, c.status FROM items i JOIN courses c ON c.id = i.course_id WHERE i.id = ? AND i.is_preview = 1 AND i.published = 1`, Number(req.params.id));
  if (!item || item.status !== 'published') return next();
  const file = item.file_id ? await storage.fileMeta(item.file_id) : null;
  res.render('preview', { title: `Preview: ${item.title}`, item, file, embed: storage.embedUrl(item.url), bodyHtml: storage.lessonHtml(item.body) });
});

router.get('/store', async (req, res) => {
  const kind = ['ebook', 'material'].includes(req.query.kind) ? req.query.kind : null;
  res.render('store', { title: 'eBooks & course materials · MahfuzAcademy', products: await catalog.products({ kind }), kind });
});

router.get('/store/:slug', async (req, res, next) => {
  const p = await one(`SELECT p.*, c.title AS course_title, c.slug AS course_slug FROM products p LEFT JOIN courses c ON c.id = p.course_id WHERE p.slug = ?`, String(req.params.slug));
  if (!p || (p.status !== 'published' && !res.locals.admin)) return next();
  const owned = res.locals.user ? await one('SELECT 1 AS x FROM library WHERE user_id = ? AND product_id = ?', res.locals.user.id, p.id) : null;
  res.render('product', { title: `${p.title} · MahfuzAcademy store`, p, owned: Boolean(owned) });
});

router.get('/trainer', (req, res) => res.render('trainer', { title: 'MD Hasan Mahfuz · Lead Trainer · MahfuzAcademy' }));

/** Organizer / sponsor logos — only files uploaded as course branding are served (not signatures or content). */
router.get('/brand/:id', async (req, res, next) => {
  const f = /^\d{1,9}$/.test(req.params.id) ? await storage.fileMeta(Number(req.params.id)) : null;
  if (!f || f.scope !== 'brand' || f.kind !== 'image') return next();
  await storage.streamFile(f, req, res);
});

router.get('/verify', (req, res) => {
  const id = util.str(req.query.id, 40).toUpperCase();
  if (id) return res.redirect(`/verify/${encodeURIComponent(id)}`);
  res.render('verify', { title: 'Verify a certificate', cert: null, snap: null, searched: false });
});
router.get('/verify/:uid', async (req, res) => {
  const uid = String(req.params.uid);
  const cert = certs.isUid(uid) ? await one('SELECT * FROM certificates WHERE uid = ?', uid) : null;
  res.render('verify', { title: 'Verify a certificate', cert, snap: cert ? JSON.parse(cert.snapshot) : null, searched: true, uid });
});

router.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /admin\nDisallow: /learn\nDisallow: /me\nDisallow: /quiz\nDisallow: /read\nAllow: /\n'));

module.exports = router;
