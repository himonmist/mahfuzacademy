'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const bcrypt = require('bcryptjs');
const { one, run, ready } = require('./db');
const seo = require('./seo');
const util = require('./util');
const pricing = require('./pricing');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY || '') ? Number(process.env.TRUST_PROXY) : 1);
app.disable('x-powered-by');
// Changes on every deploy/restart so browsers fetch the new CSS/JS instead of a cached copy.
app.locals.assetV = process.env.ASSET_VERSION || Date.now().toString(36);

const PROD = process.env.NODE_ENV === 'production';
if (PROD && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
  console.warn('WARNING: SESSION_SECRET must be set to a random string of 32+ characters in production.');
}
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

// ---- first admin -------------------------------------------------------------------------------
let bootPromise = null;
async function boot() {
  await ready();
  // The admin named in ADMIN_EMAIL / ADMIN_PASSWORD always exists. Its password is only replaced when
  // ADMIN_RESET_PASSWORD=true, so a password changed in Admin → Settings is not overwritten on restart.
  const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const envPass = process.env.ADMIN_PASSWORD || '';
  if (envEmail && envPass) {
    const ex = await one('SELECT id FROM admins WHERE email = ?', envEmail);
    if (!ex) {
      await run('INSERT INTO admins (name, email, password_hash) VALUES (?,?,?) ON CONFLICT (email) DO NOTHING', process.env.ADMIN_NAME || 'MD Hasan Mahfuz', envEmail, bcrypt.hashSync(envPass, 11));
      console.log(`Admin account created: ${envEmail}`);
    } else if (process.env.ADMIN_RESET_PASSWORD === 'true') {
      await run('UPDATE admins SET password_hash = ? WHERE id = ?', bcrypt.hashSync(envPass, 11), ex.id);
      console.log(`Admin password reset from ADMIN_PASSWORD for ${envEmail}. Remove ADMIN_RESET_PASSWORD now.`);
    }
  } else {
    const n = (await one('SELECT COUNT(*) AS n FROM admins')).n;
    if (n === 0) {
      const email = (process.env.ADMIN_EMAIL || 'admin@mahfuzacademy.site').toLowerCase();
      const generated = !process.env.ADMIN_PASSWORD;
      const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
      await run('INSERT INTO admins (name, email, password_hash) VALUES (?,?,?) ON CONFLICT (email) DO NOTHING', process.env.ADMIN_NAME || 'MD Hasan Mahfuz', email, bcrypt.hashSync(password, 11));
      console.log(`Admin account created: ${email}${generated ? `  password: ${password}  (change it in Admin → Settings)` : ''}`);
    }
  }
  await contactDefaults();
  await seedBlog();
  try { await require('./blog-queue').sync({ one, run }); } catch (e) { console.error('blog queue failed', e.message); }
  try { await require('./quiz-seed').sync({ one, tx: require('./db').tx }); } catch (e) { console.error('quiz seed failed', e.message); }
}

/** Contact number 01847347832 (WhatsApp too). Only replaces the old default, never a number set in Admin → Settings. */
const CONTACT_PHONE = '+880 1847 347 832';
/** Adds the launch articles once (first boot after the blog was added), on a publishing schedule. */
async function seedBlog() {
  if (await one("SELECT value FROM settings WHERE key = 'blog_seed_v1'")) return;
  const articles = require('./blog-articles');
  for (const a of articles) {
    if (await one('SELECT id FROM posts WHERE slug = ?', a.slug)) continue;
    const when = new Date(Date.now() + a.day * 86400000 - 60000).toISOString();
    await run(`INSERT INTO posts (title, slug, excerpt, body, cover, cover_alt, category, tags, meta_title, meta_desc, focus_keyword, status, featured, published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`, a.title, a.slug, a.excerpt, a.body, a.cover, a.cover_alt, a.category, a.tags, a.meta_title, a.meta_desc, a.focus_keyword, a.featured || 0, when);
  }
  await run("INSERT INTO settings (key, value) VALUES ('blog_seed_v1', ?) ON CONFLICT (key) DO NOTHING", new Date().toISOString());
}
async function contactDefaults() {
  const old = await one("SELECT value FROM settings WHERE key = 'contact_phone'");
  if (!old || !old.value || old.value === '+880 1716 510 858') {
    await run("INSERT INTO settings (key, value) VALUES ('contact_phone', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", CONTACT_PHONE);
  }
  await run("INSERT INTO settings (key, value) VALUES ('whatsapp_number', ?) ON CONFLICT (key) DO NOTHING", '01847347832');
  // Experience is now "20 years" (also in a home headline typed in Settings).
  await run("UPDATE settings SET value = REPLACE(REPLACE(value, '18+ years', '20 years'), '19+ years', '20 years') WHERE key IN ('hero_title', 'hero_subtitle') AND (value LIKE '%18+ years%' OR value LIKE '%19+ years%')");
}
app.locals.CONTACT_PHONE = CONTACT_PHONE;

// ---- security headers ----------------------------------------------------------------------------
app.use((req, res, next) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.nonce = nonce;
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://www.hasanmahfuz.site https://i.ytimg.com",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://iframe.mediadelivery.net",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://sandbox.sslcommerz.com https://securepay.sslcommerz.com",
    "frame-ancestors 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), display-capture=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (process.env.COOKIE_SECURE === 'true') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: PROD ? '7d' : 0 }));
app.use(express.urlencoded({ extended: false, limit: '300kb', parameterLimit: 2000 }));
app.use(express.json({ limit: '50kb' }));
app.use(cookieSession({
  name: 'ma_session',
  keys: [SESSION_SECRET],
  maxAge: 14 * 24 * 60 * 60 * 1000,
  sameSite: 'lax',
  httpOnly: true,
  secure: process.env.COOKIE_SECURE === 'true',
}));
app.use((req, res, next) => {
  if (process.env.COOKIE_SECURE === 'true' && !req.secure && req.sessionOptions) req.sessionOptions.secure = false;
  next();
});

app.get('/healthz', async (req, res) => {
  try {
    if (!bootPromise) bootPromise = boot().catch((e) => { bootPromise = null; throw e; });
    await bootPromise;
    await one('SELECT 1 AS ok');
    res.set('Cache-Control', 'no-store').json({ ok: true, db: 'up', file_cache: require('./storage').cacheStatus() });
  } catch (e) {
    // Only the kind of failure is shown (error code, which setting is wrong), never the URL, user or password.
    const conf = require('./db').databaseUrl();
    const scheme = conf.url ? `postgresql (${conf.from})` : conf.invalid || 'missing';
    console.error('healthz: database check failed:', e && e.code, e && e.message);
    const fsx = require('node:fs');
    res.status(503).set('Cache-Control', 'no-store').json({
      ok: false, db: 'down', database_url: scheme, error: (e && e.code) || (e && e.name) || 'unknown',
      // yes/no only: which settings exist, whether a .env file is present, and when this process started
      settings_present: Object.fromEntries(['NEON_DATABASE_URL', 'PG_DATABASE_URL', 'DATABASE_URL'].map((k) => [k, Boolean(process.env[k])])),
      settings_from_env_file: Boolean(process.env.__MA_ENV_FILE_KEYS) ? process.env.__MA_ENV_FILE_KEYS.split(',').filter((k) => /DATABASE_URL$/.test(k)) : [],
      env_file: fsx.existsSync(require('node:path').join(__dirname, '..', '.env')),
      started_at: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    });
  }
});

app.use(async (req, res, next) => {
  try {
    if (!bootPromise) bootPromise = boot().catch((e) => { bootPromise = null; throw e; });
    await bootPromise;
    next();
  } catch (e) { next(e); }
});

// ---- session, CSRF, flash, locals ---------------------------------------------------------------
let settingsCache = { at: 0, v: {} };
async function siteSettings() {
  if (Date.now() - settingsCache.at < 30000) return settingsCache.v;
  const rows = await require('./db').all('SELECT key, value FROM settings');
  settingsCache = { at: Date.now(), v: Object.fromEntries(rows.map((r) => [r.key, r.value])) };
  return settingsCache.v;
}
app.locals.clearSettings = () => { settingsCache.at = 0; };

app.use(async (req, res, next) => {
  if (!req.session.csrf) req.session.csrf = util.randomToken(16);
  if (!req.session.sk) req.session.sk = util.randomToken(12);
  res.locals.csrf = req.session.csrf;
  res.locals.flash = req.session.flash || null;
  req.session.flash = null;
  req.flash = (type, msg) => { req.session.flash = { type, msg }; };
  const u = req.session.uid ? await one("SELECT id, name, email, phone, password_hash, status FROM users WHERE id = ?", req.session.uid) : null;
  const a = req.session.aid ? await one('SELECT id, name, email, password_hash FROM admins WHERE id = ?', req.session.aid) : null;
  res.locals.user = u && u.status === 'active' && req.session.uv === util.passwordVersion(u.password_hash) ? { id: u.id, name: u.name, email: u.email, phone: u.phone } : null;
  res.locals.admin = a && req.session.av === util.passwordVersion(a.password_hash) ? { id: a.id, name: a.name, email: a.email } : null;
  if (req.session.uid && !res.locals.user) req.session.uid = null;
  if (req.session.aid && !res.locals.admin) req.session.aid = null;
  res.locals.path = req.path;
  res.locals.util = util;
  res.locals.price = pricing.effectivePrice;
  res.locals.site = await siteSettings();
  res.locals.title = seo.DEFAULT_TITLE;
  res.locals.metaDesc = seo.DEFAULT_DESC;
  res.locals.seo = seo;
  seo.locals(req, res);
  next();
});

// Gateway callbacks are cross-site POSTs (no session cookie, no CSRF token); they are verified server-side.
const CSRF_EXEMPT = /^\/pay\/sslcommerz\/(success|fail|cancel|ipn)$/;
app.use((req, res, next) => {
  if (req.method !== 'POST' || CSRF_EXEMPT.test(req.path)) return next();
  const multipart = /^multipart\/form-data/i.test(req.get('content-type') || '');
  const token = (req.body && req.body._csrf) || req.get('x-csrf-token') || (multipart ? req.query._csrf : undefined);
  const ok = typeof token === 'string' && token.length === req.session.csrf.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(req.session.csrf));
  if (!ok) {
    if (req.accepts(['html', 'json']) === 'json' || req.xhr) return res.status(403).json({ error: 'csrf' });
    return res.status(403).render('error', { title: 'Session expired', message: 'Your session expired or the form was out of date. Please go back, refresh the page and try again.' });
  }
  next();
});

app.use(require('../routes/public'));
app.use(require('../routes/support'));
app.use(require('../routes/blog'));
app.use(require('../routes/account'));
app.use(require('../routes/checkout'));
app.use(require('../routes/student'));
app.use(require('../routes/learn'));
app.use(require('../routes/quiz'));
// The admin panel is not linked from the public site or robots.txt; keep it out of search engines and caches.
app.use('/admin', (req, res, next) => { res.set({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Cache-Control': 'no-store' }); next(); }, require('../routes/admin'));

app.use((req, res) => { res.locals.noindex = true; res.status(404).render('error', { title: 'Page not found', message: 'The page you are looking for does not exist.' }); });
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && (err.code === 'LIMIT_FILE_SIZE' || err.name === 'MulterError')) {
    return res.status(413).render('error', { title: 'Upload rejected', message: `The file is too large or invalid (max ${require('./storage').MAX_MB} MB).` });
  }
  if (err && err.type === 'entity.too.large') return res.status(413).render('error', { title: 'Too large', message: 'The submitted form is too large.' });
  // The database refused to delete something learners have submitted work in (ON DELETE RESTRICT).
  if (err && err.code === '23503' && /quiz_attempts|submissions/.test(`${err.table || ''} ${err.detail || ''} ${err.message || ''}`)) {
    return res.status(409).render('error', { title: 'Not deleted', message: 'Learners have quiz attempts or assignment submissions in this, so it was not deleted. Unpublish or archive it instead.' });
  }
  console.error(err);
  res.status(500).render('error', { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' });
});

app.boot = boot;
module.exports = app;
