'use strict';
const express = require('express');
const { one, all } = require('../src/db');
const catalog = require('../src/catalog');
const access = require('../src/access');
const storage = require('../src/storage');
const certs = require('../src/certificates');
const util = require('../src/util');
const seo = require('../src/seo');

const router = express.Router();

router.get('/', async (req, res) => {
  const [featured, cats, upcoming, books, stats, reviews, posts] = await Promise.all([
    catalog.listCourses({ limit: 8 }),
    catalog.categories(),
    all(`SELECT id, title, slug, delivery_mode, start_date, venue, thumbnail FROM courses WHERE status = 'published' AND delivery_mode <> 'online' AND start_date >= ? ORDER BY start_date LIMIT 4`, util.today()),
    catalog.products({ limit: 4 }),
    one(`SELECT (SELECT COUNT(*) FROM courses WHERE status = 'published') AS courses, (SELECT COUNT(*) FROM users) AS learners, (SELECT COUNT(*) FROM certificates) AS certs`),
    all(`SELECT r.rating, r.comment, u.name, c.title FROM reviews r JOIN users u ON u.id = r.user_id JOIN courses c ON c.id = r.course_id WHERE r.status = 'visible' AND r.rating >= 4 AND length(coalesce(r.comment,'')) > 20 ORDER BY r.id DESC LIMIT 6`),
    all("SELECT title, slug, cover, cover_alt, category, excerpt, body, published_at FROM posts WHERE status = 'published' AND published_at <= now() ORDER BY featured DESC, published_at DESC LIMIT 3").catch(() => []),
  ]);
  res.locals.jsonld.push(seo.organization(res.locals.site), seo.website(), seo.faq(seo.FAQ));
  res.render('home', { featured, cats, upcoming, books, stats, reviews, posts, blog: require('../src/blog'), faq: seo.FAQ });
});

router.get('/courses', async (req, res) => {
  const f = { q: util.str(req.query.q, 60), cat: util.str(req.query.cat, 60), mode: req.query.mode, price: req.query.price, level: req.query.level, sort: req.query.sort };
  const [courses, cats] = await Promise.all([catalog.listCourses(f), catalog.categories()]);
  res.locals.jsonld.push(seo.breadcrumb([['Home', '/'], ['AI courses', '/courses']]), {
    '@context': 'https://schema.org', '@type': 'ItemList', name: 'AI courses at MahfuzAcademy',
    itemListElement: courses.slice(0, 30).map((c, i) => ({ '@type': 'ListItem', position: i + 1, url: seo.abs(`/courses/${c.slug}`), name: c.title })),
  });
  res.render('courses', { title: 'AI Courses in Bangladesh & Online – ChatGPT, Generative AI, Freelancing | MahfuzAcademy', metaDesc: 'Browse practical AI courses by MahfuzAcademy: ChatGPT and generative AI, AI-driven freelancing, AI for doctors, government officers and corporate teams. Online worldwide, in-person in Dhaka, with certificates.', courses, cats, f });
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
  if (course.thumbnail) res.locals.ogImage = seo.abs(util.img(course.thumbnail));
  res.locals.ogType = 'article';
  if (course.status !== 'published') res.locals.noindex = true;
  res.locals.jsonld.push(seo.course({ ...course, organizer_name: course.organizer_name }, reviews), seo.breadcrumb([['Home', '/'], ['AI courses', '/courses'], [course.title, `/courses/${course.slug}`]]));
  const where = course.delivery_mode === 'online' ? 'Online' : course.venue ? `${course.venue}${/bangladesh|dhaka/i.test(course.venue) ? '' : ', Bangladesh'}` : 'Bangladesh';
  res.render('course', { title: `${course.title} – AI Training ${course.delivery_mode === 'online' ? 'Online' : 'in ' + where} | MahfuzAcademy`.slice(0, 110), metaDesc: util.str(`${course.subtitle || course.title}. ${course.delivery_mode === 'online' ? 'Online AI course' : 'In-person AI training at ' + where}${course.start_date ? ', starts ' + util.fmtDate(course.start_date) : ''}, by ${course.instructor_name || 'MD Hasan Mahfuz'}, with certificate.`, 300), course, cur, reviews, seats, state, wished: Boolean(wished), related, books, announcements, sponsors, myReview, embed: storage.embedUrl(course.promo_video_url) });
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

router.get('/trainer', (req, res) => {
  res.locals.jsonld.push(seo.person(), seo.breadcrumb([['Home', '/'], ['Trainer', '/trainer']]));
  res.locals.ogType = 'profile';
  res.render('trainer', { title: 'MD Hasan Mahfuz – AI Trainer & Consultant in Bangladesh | MahfuzAcademy', metaDesc: 'MD Hasan Mahfuz: AI trainer, consultant and CTO with 20 years in tech. 1500+ professionals, doctors, government officers and freelancers trained in practical AI across Bangladesh, Malaysia and Cambodia.' });
});

/** Landing page for "AI training in Bangladesh" / "best AI training center" searches. */
router.get('/ai-training-bangladesh', async (req, res) => {
  const courses = await catalog.listCourses({ limit: 12 });
  res.locals.jsonld.push(seo.organization(res.locals.site), seo.faq(seo.FAQ), seo.breadcrumb([['Home', '/'], ['AI training in Bangladesh', '/ai-training-bangladesh']]));
  res.render('ai-training', { title: 'Best AI Training Center in Bangladesh – AI Courses in Dhaka & Online | MahfuzAcademy', metaDesc: 'Looking for the best AI training in Bangladesh? MahfuzAcademy offers hands-on AI courses in Dhaka and online: ChatGPT & generative AI, AI for freelancers, doctors, government and corporate teams. 1500+ trained, certificates, bKash payment.', courses, faq: seo.FAQ });
});

router.get('/sitemap.xml', async (req, res) => {
  const [courses, products, posts] = await Promise.all([
    all("SELECT slug, thumbnail, created_at FROM courses WHERE status = 'published' ORDER BY id DESC"),
    all("SELECT slug, cover, created_at FROM products WHERE status = 'published' ORDER BY id DESC").catch(() => []),
    all("SELECT slug, cover, updated_at FROM posts WHERE status = 'published' AND published_at <= now() ORDER BY published_at DESC").catch(() => []),
  ]);
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : undefined);
  const entries = [
    { loc: '/', freq: 'daily', priority: '1.0', image: '/img/trainer.jpg' },
    { loc: '/ai-training-bangladesh', freq: 'weekly', priority: '0.9' },
    { loc: '/courses', freq: 'daily', priority: '0.9' },
    { loc: '/trainer', freq: 'monthly', priority: '0.8', image: '/img/trainer.jpg' },
    { loc: '/contact', freq: 'monthly', priority: '0.6' },
    { loc: '/blog', freq: 'daily', priority: '0.8' },
    ...posts.map((b) => ({ loc: `/blog/${b.slug}`, freq: 'monthly', priority: '0.7', lastmod: day(b.updated_at), image: b.cover ? util.img(b.cover) : undefined })),
    { loc: '/store', freq: 'weekly', priority: '0.6' },
    { loc: '/verify', freq: 'yearly', priority: '0.4' },
    ...courses.map((c) => ({ loc: `/courses/${c.slug}`, freq: 'weekly', priority: '0.8', lastmod: day(c.created_at), image: c.thumbnail ? util.img(c.thumbnail) : undefined })),
    ...products.map((p) => ({ loc: `/store/${p.slug}`, freq: 'monthly', priority: '0.5', lastmod: day(p.created_at) })),
  ];
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(seo.sitemap(entries));
});

router.get('/llms.txt', async (req, res) => {
  const [courses, posts] = await Promise.all([
    all("SELECT title, slug, subtitle, price, sale_price, delivery_mode, start_date FROM courses WHERE status = 'published' ORDER BY featured DESC, id DESC LIMIT 50"),
    all("SELECT title, slug, excerpt FROM posts WHERE status = 'published' AND published_at <= now() ORDER BY published_at DESC LIMIT 30").catch(() => []),
  ]);
  res.type('text/plain; charset=utf-8').set('Cache-Control', 'public, max-age=3600').send(seo.llms(res.locals.site || {}, courses, posts));
});

/** Organizer / sponsor logos — only files uploaded as course branding are served (not signatures or content). */
router.get('/brand/:id', async (req, res, next) => {
  const f = /^\d{1,9}$/.test(req.params.id) ? await storage.fileMeta(Number(req.params.id)) : null;
  if (!f || f.scope !== 'brand' || f.kind !== 'image') return next();
  await storage.streamFile(f, req, res, { publicCache: true });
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

router.get('/robots.txt', (req, res) => res.type('text').send(seo.robots()));

module.exports = router;
