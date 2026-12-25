'use strict';
/** Admin: login, dashboard, orders & payments, coupons, store, users, reviews, categories, settings, logs. */
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { one, all, run, insert, logActivity } = require('../src/db');
const { requireAdmin, rateLimit, loginBlocked } = require('../src/auth');
const pay = require('../src/payments');
const pricing = require('../src/pricing');
const storage = require('../src/storage');
const { smtpConfigured } = require('../src/mailer');
const util = require('../src/util');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: storage.MAX_MB * 1024 * 1024, files: 1, fields: 40 } });
const DUMMY = bcrypt.hashSync('timing-equaliser', 10);
const log = (req, res, action, detail, courseId = null) => logActivity({ actorType: 'admin', actorId: res.locals.admin.id, actorLabel: res.locals.admin.email, action, detail, courseId, ip: req.ip });

router.get('/login', (req, res) => {
  if (res.locals.admin) return res.redirect('/admin');
  res.render('admin/login', { title: 'Admin login', error: null, email: '' });
});
router.post('/login', rateLimit({ max: 20 }), async (req, res) => {
  const email = util.str(req.body.email, 254).toLowerCase();
  const blocked = await loginBlocked('admin_login_failed', email, req.ip);
  if (blocked) return res.status(429).render('admin/login', { title: 'Admin login', error: blocked, email });
  const a = await one('SELECT * FROM admins WHERE email = ?', email);
  if (!(await bcrypt.compare(String(req.body.password || ''), a ? a.password_hash : DUMMY)) || !a) {
    await logActivity({ actorType: 'admin', actorLabel: email, action: 'admin_login_failed', ip: req.ip });
    return res.status(401).render('admin/login', { title: 'Admin login', error: 'Email or password is incorrect.', email });
  }
  req.session.aid = a.id;
  req.session.av = util.passwordVersion(a.password_hash);
  req.session.csrf = util.randomToken(16);
  await logActivity({ actorType: 'admin', actorId: a.id, actorLabel: a.email, action: 'admin_login', ip: req.ip });
  res.redirect('/admin');
});
router.post('/logout', (req, res) => {
  req.session.aid = null;
  req.session.av = null;
  res.redirect('/admin/login');
});

router.use(requireAdmin);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); res.locals.adminArea = true; next(); });
router.use(async (req, res, next) => {
  try { res.locals.newEnquiries = Number((await one("SELECT COUNT(*) AS n FROM enquiries WHERE status = 'new'")).n) || 0; } catch (e) { res.locals.newEnquiries = 0; }
  next();
});

router.get('/', async (req, res) => {
  const stats = await one(`SELECT
    (SELECT COUNT(*) FROM users) AS users,
    (SELECT COUNT(*) FROM courses WHERE status = 'published') AS courses,
    (SELECT COUNT(*) FROM enrollments WHERE status = 'active') AS enrollments,
    (SELECT COALESCE(SUM(amount), 0) FROM orders WHERE status = 'paid') AS revenue,
    (SELECT COALESCE(SUM(amount), 0) FROM orders WHERE status = 'paid' AND paid_at > now() - interval '30 days') AS revenue30,
    (SELECT COUNT(*) FROM orders WHERE status = 'review') AS to_verify,
    (SELECT COUNT(*) FROM submissions WHERE status = 'submitted') AS to_grade,
    (SELECT COUNT(*) FROM attendance WHERE status = 'pending') AS to_approve,
    (SELECT COUNT(*) FROM certificates) AS certs,
    (SELECT COUNT(*) FROM quiz_attempts WHERE violations > 0 AND started_at > now() - interval '7 days') AS flagged`);
  const [orders, activity, top] = await Promise.all([
    all('SELECT o.*, u.name FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 8'),
    all('SELECT * FROM activities ORDER BY id DESC LIMIT 12'),
    all(`SELECT c.id, c.title, COUNT(e.id) AS n FROM courses c LEFT JOIN enrollments e ON e.course_id = c.id AND e.status = 'active' GROUP BY c.id ORDER BY n DESC LIMIT 5`),
  ]);
  res.render('admin/dashboard', { title: 'Admin dashboard', stats, orders, activity, top });
});

// ---------------------------------------------------------------- orders & payments
router.get('/orders', async (req, res) => {
  const st = ['pending', 'review', 'paid', 'failed', 'cancelled', 'refunded'].includes(req.query.status) ? req.query.status : null;
  const orders = await all(`SELECT o.*, u.name, u.email, c.code AS coupon FROM orders o JOIN users u ON u.id = o.user_id LEFT JOIN coupons c ON c.id = o.coupon_id
     ${st ? 'WHERE o.status = ?' : ''} ORDER BY (o.status = 'review') DESC, o.id DESC LIMIT 500`, ...(st ? [st] : []));
  res.render('admin/orders', { title: 'Orders & payments', orders, st });
});
router.post('/orders/:id/:act', async (req, res) => {
  const o = await one('SELECT * FROM orders WHERE id = ?', Number(req.params.id));
  if (!o) return res.redirect('/admin/orders');
  if (req.params.act === 'approve') {
    const r = await pay.fulfillOrder(o.id, { ref: o.manual_trx || 'ADMIN', by: 'admin' });
    req.flash(r.error ? 'error' : 'success', r.error || `Order ${o.tran_id} approved and access granted.`);
  } else if (req.params.act === 'reject' && ['review', 'pending'].includes(o.status)) {
    await run("UPDATE orders SET status = 'failed', note = ? WHERE id = ?", util.str(req.body.note, 300) || 'Payment could not be verified', o.id);
    if (o.item_type === 'course') await run("UPDATE enrollments SET status = 'cancelled' WHERE user_id = ? AND course_id = ? AND status = 'pending'", o.user_id, o.item_id);
    req.flash('success', 'Order rejected.');
  } else if (req.params.act === 'refund' && o.status === 'paid') {
    await run("UPDATE orders SET status = 'refunded' WHERE id = ?", o.id);
    if (o.item_type === 'course') await run("UPDATE enrollments SET status = 'cancelled' WHERE user_id = ? AND course_id = ?", o.user_id, o.item_id);
    else await run('DELETE FROM library WHERE user_id = ? AND product_id = ?', o.user_id, o.item_id);
    req.flash('success', 'Order marked refunded and access removed.');
  }
  await log(req, res, `order_${req.params.act}`.slice(0, 30), o.tran_id);
  res.redirect('/admin/orders');
});

// ---------------------------------------------------------------- coupons
router.get('/coupons', async (req, res) => {
  res.render('admin/coupons', { title: 'Coupons', coupons: await all('SELECT * FROM coupons ORDER BY id DESC'), courses: await all('SELECT id, title FROM courses ORDER BY title'), products: await all('SELECT id, title FROM products ORDER BY title') });
});
router.post('/coupons', async (req, res) => {
  const code = pricing.normCode(req.body.code);
  const applies = ['all', 'course', 'product'].includes(req.body.applies_to) ? req.body.applies_to : 'all';
  const target = applies === 'course' ? util.int(req.body.course_id, 0) || null : applies === 'product' ? util.int(req.body.product_id, 0) || null : null;
  if (code.length < 3) { req.flash('error', 'Coupon code must be at least 3 characters.'); return res.redirect('/admin/coupons'); }
  if (await one('SELECT 1 AS x FROM coupons WHERE code = ?', code)) { req.flash('error', 'That code already exists.'); return res.redirect('/admin/coupons'); }
  await insert('INSERT INTO coupons (code, pct_off, amount_off, applies_to, target_id, max_uses, expires_at) VALUES (?,?,?,?,?,?,?)',
    code, util.clamp(util.int(req.body.pct_off, 0), 0, 100), Math.max(0, util.int(req.body.amount_off, 0)), applies, target,
    String(req.body.max_uses || '').trim() ? Math.max(1, util.int(req.body.max_uses, 1)) : null, util.isDate(req.body.expires_at) ? req.body.expires_at : null);
  await log(req, res, 'coupon_create', code);
  res.redirect('/admin/coupons');
});
router.post('/coupons/:id/toggle', async (req, res) => {
  await run('UPDATE coupons SET active = 1 - active WHERE id = ?', Number(req.params.id));
  res.redirect('/admin/coupons');
});

// ---------------------------------------------------------------- store (eBooks & materials)
router.get('/products', async (req, res) => {
  res.render('admin/products', { title: 'eBooks & materials', products: await all(`SELECT p.*, (SELECT COUNT(*) FROM library l WHERE l.product_id = p.id) AS owners FROM products p ORDER BY p.id DESC`) });
});
router.get('/products/new', async (req, res) => {
  res.render('admin/product-form', { title: 'New product', p: { kind: 'ebook', status: 'draft', price: 0, author: 'MD Hasan Mahfuz' }, courses: await all('SELECT id, title FROM courses ORDER BY title'), file: null, error: null });
});
async function saveProduct(req, res, ex) {
  const b = req.body;
  const p = {
    title: util.str(b.title, 200), kind: b.kind === 'material' ? 'material' : 'ebook', author: util.str(b.author, 100) || 'MD Hasan Mahfuz',
    description: util.str(b.description, 20000), cover: /^(https:\/\/[^\s"'<>]+|\/img\/[\w./-]+)$/.test(util.str(b.cover, 500)) ? util.str(b.cover, 500) : null,
    price: Math.max(0, util.int(b.price, 0)), sale_price: String(b.sale_price || '').trim() ? Math.max(0, util.int(b.sale_price, 0)) : null,
    course_id: util.int(b.course_id, 0) || null, pages: util.int(b.pages, 0) || null, status: b.status === 'published' ? 'published' : 'draft',
  };
  const fail = async (error) => res.status(400).render('admin/product-form', { title: 'Product', p: { ...ex, ...p }, courses: await all('SELECT id, title FROM courses ORDER BY title'), file: null, error });
  if (!p.title) return fail('Title is required.');
  let fileId = ex ? ex.file_id : null;
  if (req.file) {
    const r = await storage.saveFile(req.file.buffer, req.file.originalname, { allowed: ['pdf'] });
    if (r.error) return fail(r.error);
    if (fileId) await storage.deleteFile(fileId);
    fileId = r.id;
  }
  if (p.status === 'published' && !fileId) return fail('Upload the PDF before publishing.');
  if (ex) {
    await run('UPDATE products SET title=?, kind=?, author=?, description=?, cover=?, price=?, sale_price=?, course_id=?, pages=?, status=?, file_id=? WHERE id = ?',
      p.title, p.kind, p.author, p.description, p.cover, p.price, p.sale_price, p.course_id, p.pages, p.status, fileId, ex.id);
  } else {
    const slug = util.slugify(p.title) + '-' + util.randomToken(2);
    await insert('INSERT INTO products (title, slug, kind, author, description, cover, price, sale_price, course_id, pages, status, file_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      p.title, slug, p.kind, p.author, p.description, p.cover, p.price, p.sale_price, p.course_id, p.pages, p.status, fileId);
  }
  await log(req, res, ex ? 'product_update' : 'product_create', p.title);
  req.flash('success', 'Saved.');
  res.redirect('/admin/products');
}
router.post('/products', upload.single('file'), (req, res) => saveProduct(req, res, null));
router.get('/products/:id/edit', async (req, res) => {
  const p = await one('SELECT * FROM products WHERE id = ?', Number(req.params.id));
  if (!p) return res.redirect('/admin/products');
  res.render('admin/product-form', { title: 'Edit product', p, courses: await all('SELECT id, title FROM courses ORDER BY title'), file: p.file_id ? await storage.fileMeta(p.file_id) : null, error: null });
});
router.post('/products/:id', upload.single('file'), async (req, res) => {
  const p = await one('SELECT * FROM products WHERE id = ?', Number(req.params.id));
  if (!p) return res.redirect('/admin/products');
  return saveProduct(req, res, p);
});

// ---------------------------------------------------------------- categories
router.get('/categories', async (req, res) => res.render('admin/categories', { title: 'Categories', cats: await all('SELECT * FROM categories ORDER BY position, name') }));
router.post('/categories', async (req, res) => {
  const name = util.str(req.body.name, 60);
  if (name) await run('INSERT INTO categories (name, slug, icon, color, position) VALUES (?,?,?,?,?) ON CONFLICT (slug) DO NOTHING', name, util.slugify(name), util.str(req.body.icon, 8) || '✨', /^#[0-9a-fA-F]{6}$/.test(req.body.color || '') ? req.body.color : '#0E7C86', util.int(req.body.position, 0));
  res.redirect('/admin/categories');
});
router.post('/categories/:id/delete', async (req, res) => {
  await run('DELETE FROM categories WHERE id = ?', Number(req.params.id));
  res.redirect('/admin/categories');
});

// ---------------------------------------------------------------- users
router.get('/users', async (req, res) => {
  const q = util.str(req.query.q, 80);
  const like = `%${q.replace(/[%_\\]/g, (m) => '\\' + m)}%`;
  const users = await all(`SELECT u.id, u.name, u.email, u.phone, u.status, u.created_at, u.last_login_at, (SELECT COUNT(*) FROM enrollments e WHERE e.user_id = u.id) AS courses
    FROM users u ${q ? 'WHERE u.name ILIKE ? OR u.email ILIKE ? OR u.phone ILIKE ?' : ''} ORDER BY u.id DESC LIMIT 300`, ...(q ? [like, like, like] : []));
  res.render('admin/users', { title: 'Learners', users, q });
});
router.get('/users/:id', async (req, res) => {
  const u = await one('SELECT id, name, email, phone, status, created_at, last_login_at FROM users WHERE id = ?', Number(req.params.id));
  if (!u) return res.redirect('/admin/users');
  const [enrollments, orders, activity] = await Promise.all([
    all('SELECT e.*, c.title FROM enrollments e JOIN courses c ON c.id = e.course_id WHERE e.user_id = ? ORDER BY e.id DESC', u.id),
    all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC', u.id),
    all('SELECT * FROM activities WHERE actor_type = ? AND actor_id = ? ORDER BY id DESC LIMIT 50', 'user', u.id),
  ]);
  res.render('admin/user', { title: u.name, u, enrollments, orders, activity });
});
router.post('/users/:id/status', async (req, res) => {
  const st = req.body.status === 'blocked' ? 'blocked' : 'active';
  await run('UPDATE users SET status = ? WHERE id = ?', st, Number(req.params.id));
  await log(req, res, 'user_' + st, `user ${req.params.id}`);
  res.redirect(`/admin/users/${Number(req.params.id)}`);
});

// ---------------------------------------------------------------- reviews
router.get('/reviews', async (req, res) => {
  res.render('admin/reviews', { title: 'Reviews', reviews: await all('SELECT r.*, u.name, c.title FROM reviews r JOIN users u ON u.id = r.user_id JOIN courses c ON c.id = r.course_id ORDER BY r.id DESC LIMIT 300') });
});
router.post('/reviews/:id/toggle', async (req, res) => {
  await run("UPDATE reviews SET status = CASE WHEN status = 'visible' THEN 'hidden' ELSE 'visible' END WHERE id = ?", Number(req.params.id));
  res.redirect('/admin/reviews');
});

// ---------------------------------------------------------------- settings & logs
const SETTING_KEYS = ['bkash_number', 'nagad_number', 'payment_note', 'contact_email', 'contact_phone', 'whatsapp_number', 'contact_address', 'cert_signer_title', 'hero_title', 'hero_subtitle', 'facebook_url', 'linkedin_url', 'youtube_url', 'google_site_verification', 'bing_site_verification'];
router.get('/settings', async (req, res) => {
  res.render('admin/settings', { title: 'Settings', admins: await all('SELECT id, name, email, created_at FROM admins ORDER BY id'), keys: SETTING_KEYS,
    diag: { db: require('../src/db').databaseUrl().url ? `Postgres (Neon, ${require('../src/db').databaseUrl().from})` : 'Embedded PGlite (development)', smtp: smtpConfigured(), sslcz: pay.sslczConfigured() ? (process.env.SSLCZ_SANDBOX === 'false' ? 'Live' : 'Sandbox') : 'Not configured', https: req.secure, ip: req.ip, maxUpload: storage.MAX_MB } });
});
router.post('/settings/test-email', rateLimit({ max: 10 }), async (req, res) => {
  const { sendMail } = require('../src/mailer');
  const r = await sendMail({ to: res.locals.admin.email, subject: 'MahfuzAcademy test email', html: require('../src/notify').layout('Email is working ✅', '<p>This test email was sent from Admin → Settings. Contact-page enquiries, receipts and certificates will be delivered the same way.</p>') });
  if (r.status === 'sent') req.flash('success', `Test email sent to ${res.locals.admin.email}. Check the inbox (and spam).`);
  else req.flash('error', r.status === 'logged' ? 'SMTP is not configured: set SMTP_HOST, SMTP_USER and SMTP_PASS on the server, then restart.' : `Sending failed: ${r.error}`);
  res.redirect('/admin/settings');
});
router.post('/settings', async (req, res) => {
  for (const k of SETTING_KEYS) {
    if (req.body[k] === undefined) continue;
    await run('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', k, util.str(req.body[k], 1000));
  }
  req.app.locals.clearSettings();
  await log(req, res, 'settings_update', null);
  req.flash('success', 'Settings saved.');
  res.redirect('/admin/settings');
});
router.post('/settings/password', async (req, res) => {
  const a = await one('SELECT * FROM admins WHERE id = ?', res.locals.admin.id);
  const pw = String(req.body.new_password || '');
  if (!(await bcrypt.compare(String(req.body.current_password || ''), a.password_hash))) { req.flash('error', 'Current password is incorrect.'); return res.redirect('/admin/settings'); }
  if (pw.length < 10) { req.flash('error', 'Admin passwords need at least 10 characters.'); return res.redirect('/admin/settings'); }
  const hash = await bcrypt.hash(pw, 12);
  await run('UPDATE admins SET password_hash = ? WHERE id = ?', hash, a.id);
  req.session.av = util.passwordVersion(hash);
  await log(req, res, 'admin_password', null);
  req.flash('success', 'Password changed. Other sessions were signed out.');
  res.redirect('/admin/settings');
});
router.post('/settings/admins', async (req, res) => {
  const email = util.str(req.body.email, 254).toLowerCase();
  const pw = String(req.body.password || '');
  if (!util.isEmail(email) || pw.length < 10 || !util.str(req.body.name, 100)) { req.flash('error', 'Name, valid email and a 10+ character password are required.'); return res.redirect('/admin/settings'); }
  await run('INSERT INTO admins (name, email, password_hash) VALUES (?,?,?) ON CONFLICT (email) DO NOTHING', util.str(req.body.name, 100), email, await bcrypt.hash(pw, 12));
  await log(req, res, 'admin_add', email);
  req.flash('success', 'Admin added.');
  res.redirect('/admin/settings');
});
router.get('/activity', async (req, res) => res.render('admin/activity', { title: 'Activity log', rows: await all('SELECT * FROM activities ORDER BY id DESC LIMIT 500') }));
router.get('/enquiries', async (req, res) => {
  const status = req.query.status === 'handled' ? 'handled' : req.query.status === 'all' ? 'all' : 'new';
  const rows = await all(`SELECT e.*, c.title AS course_title FROM enquiries e LEFT JOIN courses c ON c.id = e.course_id ${status === 'all' ? '' : 'WHERE e.status = ?'} ORDER BY e.id DESC LIMIT 300`, ...(status === 'all' ? [] : [status]));
  res.render('admin/enquiries', { title: 'Enquiries', rows, status });
});
router.post('/enquiries/:id/status', async (req, res) => {
  const st = req.body.status === 'new' ? 'new' : 'handled';
  await run('UPDATE enquiries SET status = ? WHERE id = ?', st, Number(req.params.id));
  res.redirect('/admin/enquiries' + (st === 'new' ? '?status=handled' : ''));
});
router.get('/emails', async (req, res) => res.render('admin/emails', { title: 'Email outbox', rows: await all('SELECT id, to_email, subject, status, error, created_at FROM emails ORDER BY id DESC LIMIT 300') }));
router.get('/emails/:id', async (req, res) => {
  const e = await one('SELECT * FROM emails WHERE id = ?', Number(req.params.id));
  if (!e) return res.redirect('/admin/emails');
  // Shown in a sandboxed iframe via srcdoc so email HTML cannot run scripts in the admin origin.
  res.render('admin/email', { title: e.subject, e });
});

router.use(require('./admin-safety'));
router.use(require('./admin-blog'));
router.use(require('./admin-reports'));
router.use(require('./admin-courses'));

module.exports = router;
