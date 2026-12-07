'use strict';
/** Public blog: list, category pages, article pages (BlogPosting structured data) and RSS feed. */
const express = require('express');
const { one, all, run } = require('../src/db');
const blog = require('../src/blog');
const seo = require('../src/seo');
const util = require('../src/util');
const catalog = require('../src/catalog');

const router = express.Router();
const PER_PAGE = 12;
const LIVE = "status = 'published' AND published_at <= now()";
const cols = 'id, title, slug, excerpt, body, cover, cover_alt, category, tags, author, published_at, updated_at, featured, lang';

router.get('/blog', async (req, res) => {
  const cat = blog.CATEGORIES.includes(req.query.cat) ? req.query.cat : null;
  const page = Math.max(1, util.int(req.query.page, 1));
  const where = cat ? `${LIVE} AND category = ?` : LIVE;
  const params = cat ? [cat] : [];
  const [posts, total, cats] = await Promise.all([
    all(`SELECT ${cols} FROM posts WHERE ${where} ORDER BY featured DESC, published_at DESC LIMIT ${PER_PAGE} OFFSET ${(page - 1) * PER_PAGE}`, ...params),
    one(`SELECT COUNT(*) AS n FROM posts WHERE ${where}`, ...params),
    all(`SELECT category, COUNT(*) AS n FROM posts WHERE ${LIVE} GROUP BY category ORDER BY n DESC`),
  ]);
  const pages = Math.max(1, Math.ceil(Number(total.n) / PER_PAGE));
  res.locals.jsonld.push(seo.breadcrumb([['Home', '/'], ['Blog', '/blog'], ...(cat ? [[cat, `/blog?cat=${encodeURIComponent(cat)}`]] : [])]), {
    '@context': 'https://schema.org', '@type': 'Blog', '@id': `${seo.SITE()}/blog#blog`, name: 'MahfuzAcademy Blog', url: seo.abs('/blog'),
    description: 'Practical guides on AI tools, ChatGPT, freelancing and AI at work in Bangladesh by MD Hasan Mahfuz.',
    publisher: { '@id': `${seo.SITE()}/#organization` },
    blogPost: posts.slice(0, 10).map((p) => ({ '@type': 'BlogPosting', headline: p.title, url: seo.abs(`/blog/${p.slug}`), datePublished: new Date(p.published_at).toISOString() })),
  });
  if (page > 1) res.locals.canonical = `${seo.SITE()}/blog?${cat ? `cat=${encodeURIComponent(cat)}&` : ''}page=${page}`;
  else if (cat) res.locals.canonical = `${seo.SITE()}/blog?cat=${encodeURIComponent(cat)}`;
  res.render('blog/index', {
    title: cat ? `${cat} articles – AI guides for Bangladesh | MahfuzAcademy Blog` : 'AI Blog Bangladesh – ChatGPT, AI Tools & Freelancing Guides | MahfuzAcademy',
    metaDesc: 'Practical, plain-language guides on ChatGPT, AI tools, AI freelancing and using AI at work in Bangladesh, written by AI trainer MD Hasan Mahfuz.',
    posts, cats, cat, page, pages, blog,
  });
});

router.get('/blog/feed.xml', async (req, res) => {
  const posts = await all(`SELECT ${cols} FROM posts WHERE ${LIVE} ORDER BY published_at DESC LIMIT 30`);
  const x = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const items = posts.map((p) => `<item><title>${x(p.title)}</title><link>${seo.abs(`/blog/${p.slug}`)}</link><guid>${seo.abs(`/blog/${p.slug}`)}</guid><pubDate>${new Date(p.published_at).toUTCString()}</pubDate><category>${x(p.category)}</category><description>${x(blog.excerptOf(p))}</description></item>`).join('');
  res.type('application/rss+xml').set('Cache-Control', 'public, max-age=1800').send(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>MahfuzAcademy Blog</title><link>${seo.abs('/blog')}</link><description>AI guides for Bangladesh by MD Hasan Mahfuz</description><language>en</language>${items}</channel></rss>`);
});

router.get('/blog/:slug', async (req, res, next) => {
  const p = await one('SELECT * FROM posts WHERE slug = ?', String(req.params.slug));
  const visible = p && p.status === 'published' && new Date(p.published_at) <= new Date();
  if (!p || (!visible && !res.locals.admin)) return next();
  if (visible) run('UPDATE posts SET views = views + 1 WHERE id = ?', p.id).catch(() => {});
  const { html, toc } = blog.render(p.body);
  const [related, courses] = await Promise.all([
    all(`SELECT ${cols} FROM posts WHERE ${LIVE} AND id <> ? ORDER BY (category = ?) DESC, published_at DESC LIMIT 3`, p.id, p.category),
    catalog.listCourses({ limit: 3 }),
  ]);
  const url = seo.abs(`/blog/${p.slug}`);
  const image = p.cover ? seo.abs(util.img(p.cover)) : seo.abs('/img/trainer.jpg');
  res.locals.ogType = 'article';
  res.locals.ogImage = image;
  if (!visible) res.locals.noindex = true;
  res.locals.jsonld.push({
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    headline: util.str(p.title, 110),
    description: p.meta_desc || blog.excerptOf(p),
    image: [image],
    datePublished: new Date(p.published_at || p.created_at).toISOString(),
    dateModified: new Date(p.updated_at || p.published_at || p.created_at).toISOString(),
    author: { '@type': 'Person', '@id': `${seo.SITE()}/trainer#person`, name: p.author, url: seo.abs('/trainer') },
    publisher: { '@type': 'Organization', '@id': `${seo.SITE()}/#organization`, name: 'MahfuzAcademy', logo: { '@type': 'ImageObject', url: seo.abs('/img/trainer.jpg') } },
    articleSection: p.category,
    keywords: [p.focus_keyword, ...(p.tags || '').split(',')].map((t) => (t || '').trim()).filter(Boolean).join(', '),
    wordCount: blog.words(p.body),
    inLanguage: p.lang === 'bn' ? 'bn-BD' : 'en',
  }, seo.breadcrumb([['Home', '/'], ['Blog', '/blog'], [p.category, `/blog?cat=${encodeURIComponent(p.category)}`], [p.title, `/blog/${p.slug}`]]));
  res.render('blog/post', {
    title: p.meta_title || `${p.title} | MahfuzAcademy Blog`,
    metaDesc: p.meta_desc || blog.excerptOf(p),
    p, html, toc, related, courses, url, blog, visible,
    minutes: blog.readingMinutes(p.body),
  });
});

module.exports = router;
