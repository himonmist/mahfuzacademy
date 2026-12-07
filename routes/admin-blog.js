'use strict';
/** Admin: write, schedule and publish blog articles (mounted inside the admin router, so admins only). */
const express = require('express');
const multer = require('multer');
const { one, all, run, insert, logActivity } = require('../src/db');
const storage = require('../src/storage');
const blog = require('../src/blog');
const util = require('../src/util');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 40 } }).single('cover_file');
const isWebp = (b) => Boolean(b && b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP');

async function uniqueSlug(base, exceptId = 0) {
  const root = util.slugify(base, 'article').slice(0, 80);
  let slug = root;
  for (let i = 2; await one('SELECT id FROM posts WHERE slug = ? AND id <> ?', slug, exceptId); i++) slug = `${root}-${i}`;
  return slug;
}

const blank = { title: '', slug: '', excerpt: '', body: '', cover: '', cover_alt: '', category: 'AI Skills', tags: '', meta_title: '', meta_desc: '', focus_keyword: '', author: 'MD Hasan Mahfuz', lang: 'en', status: 'draft', featured: 0, published_at: null };

router.get('/posts', async (req, res) => {
  const posts = await all('SELECT id, title, slug, category, status, featured, views, published_at, updated_at, body FROM posts ORDER BY COALESCE(published_at, created_at) DESC');
  res.render('admin/posts', { title: 'Blog', posts, blog });
});
router.get('/posts/new', (req, res) => res.render('admin/post-form', { title: 'New article', p: blank, error: null, cats: blog.CATEGORIES }));
router.get('/posts/:id/edit', async (req, res) => {
  const p = await one('SELECT * FROM posts WHERE id = ?', Number(req.params.id));
  if (!p) return res.redirect('/admin/posts');
  res.render('admin/post-form', { title: 'Edit article', p, error: null, cats: blog.CATEGORIES });
});

async function save(req, res, ex) {
  const b = req.body || {};
  const when = util.str(b.published_at, 16);
  const f = {
    title: util.str(b.title, 200),
    excerpt: util.str(b.excerpt, 300),
    body: String(b.body || '').slice(0, 200000),
    cover_alt: util.str(b.cover_alt, 200),
    category: blog.CATEGORIES.includes(b.category) ? b.category : 'AI Skills',
    tags: util.str(b.tags, 300),
    meta_title: util.str(b.meta_title, 120),
    meta_desc: util.str(b.meta_desc, 320),
    focus_keyword: util.str(b.focus_keyword, 100),
    author: util.str(b.author, 100) || 'MD Hasan Mahfuz',
    lang: b.lang === 'bn' ? 'bn' : 'en',
    status: b.status === 'published' ? 'published' : 'draft',
    featured: b.featured === 'on' ? 1 : 0,
  };
  const coverText = util.str(b.cover, 500);
  f.cover = /^(https:\/\/[^\s"'<>]+|\/img\/[\w./-]+|\/brand\/\d+)$/.test(coverText) ? coverText : null;
  const fail = (error) => res.status(400).render('admin/post-form', { title: ex ? 'Edit article' : 'New article', p: { ...(ex || blank), ...f, slug: b.slug }, error, cats: blog.CATEGORIES });
  if (f.title.length < 5) return fail('Please write a title (at least 5 characters).');
  if (f.status === 'published' && blog.words(f.body) < 50) return fail('The article is too short to publish.');
  if (req.file && req.file.size) {
    if (!storage.isPngOrJpeg(req.file.buffer) && !isWebp(req.file.buffer)) return fail('Cover: please upload a JPG, PNG or WebP image.');
    const r = await storage.saveFile(req.file.buffer, req.file.originalname, { allowed: ['image'], scope: 'brand' });
    if (r.error) return fail(r.error);
    f.cover = `/brand/${r.id}`;
  }
  const slug = await uniqueSlug(util.str(b.slug, 100) || f.title, ex ? ex.id : 0);
  // Publish date: the chosen date/time (Dhaka time), else keep the old one, else now when publishing.
  let published = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(when) ? new Date(`${when}:00+06:00`).toISOString() : (ex && ex.published_at) || null;
  if (f.status === 'published' && !published) published = new Date().toISOString();
  const cols = Object.keys(f);
  let id;
  if (ex) {
    await run(`UPDATE posts SET ${cols.map((k) => `${k} = ?`).join(', ')}, slug = ?, published_at = ?, updated_at = now() WHERE id = ?`, ...Object.values(f), slug, published, ex.id);
    id = ex.id;
  } else {
    id = await insert(`INSERT INTO posts (${cols.join(', ')}, slug, published_at) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`, ...Object.values(f), slug, published);
  }
  await logActivity({ actorType: 'admin', actorId: res.locals.admin.id, actorLabel: res.locals.admin.email, action: ex ? 'post_update' : 'post_create', detail: f.title, ip: req.ip });
  req.flash('success', f.status === 'published' ? (new Date(published) > new Date() ? `Scheduled for ${util.fmtDateTime(published)}.` : 'Article published.') : 'Draft saved.');
  res.redirect(`/admin/posts/${id}/edit`);
}
router.post('/posts', upload, (req, res) => save(req, res, null));
router.post('/posts/:id', upload, async (req, res) => {
  const ex = await one('SELECT * FROM posts WHERE id = ?', Number(req.params.id));
  if (!ex) return res.redirect('/admin/posts');
  return save(req, res, ex);
});
router.post('/posts/:id/delete', async (req, res) => {
  await run('DELETE FROM posts WHERE id = ?', Number(req.params.id));
  req.flash('success', 'Article deleted.');
  res.redirect('/admin/posts');
});

module.exports = router;
