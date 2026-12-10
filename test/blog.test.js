'use strict';
/** Blog: launch articles, article page SEO, scheduling, admin editor, sitemap and feed. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, adminLogin, png } = require('./helpers');
const db = require('../src/db');
const blog = require('../src/blog');

let admin;
test.before(async () => { await start(); admin = new Client(); await adminLogin(admin); });
test.after(() => stop());

const ld = (html) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test('markdown renderer: headings with ids, lists, links, tables; HTML is escaped', () => {
  const { html, toc } = blog.render('## First part\n\nHello **world** and [courses](/courses) and [x](javascript:alert(1)).\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>');
  assert.match(html, /<h2 id="first-part">First part<\/h2>/);
  assert.match(html, /<strong>world<\/strong>/);
  assert.match(html, /<a href="\/courses">courses<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<td>1<\/td>/);
  assert.doesNotMatch(html, /<script>/);
  assert.deepEqual(toc.map((t) => t.id), ['first-part']);
});

test('launch articles are added once; scheduled ones stay hidden until their date', async () => {
  const launch = require('../src/blog-articles').map((x) => x.slug);
  const all = (await db.all('SELECT slug, published_at FROM posts ORDER BY published_at')).filter((p) => launch.includes(p.slug));
  assert.equal(all.length, 6);
  const c = new Client();
  const list = await c.get('/blog');
  assert.equal(list.status, 200);
  assert.match(list.text, /How to choose an AI training program in Bangladesh/);
  assert.match(list.text, /AI tools for freelancers in Bangladesh/);
  assert.doesNotMatch(list.text, /Corporate AI training in Bangladesh: a 90-day plan/, 'scheduled article is not listed yet');
  const future = await c.get('/blog/corporate-ai-training-bangladesh');
  assert.equal(future.status, 404);
  const asAdmin = await admin.get('/blog/corporate-ai-training-bangladesh');
  assert.equal(asAdmin.status, 200);
  assert.match(asAdmin.text, /noindex/);
});

test('article page: title, canonical, BlogPosting + breadcrumb data, table of contents, internal links, cover', async () => {
  const r = await new Client().get('/blog/how-to-choose-ai-training-program-bangladesh');
  assert.equal(r.status, 200);
  assert.match(r.text, /<title>How to Choose AI Training in Bangladesh: 8 Questions to Ask<\/title>/);
  assert.match(r.text, /<link rel="canonical" href="https:\/\/mahfuzacademy\.site\/blog\/how-to-choose-ai-training-program-bangladesh">/);
  const post = ld(r.text).find((j) => j['@type'] === 'BlogPosting');
  assert.ok(post);
  assert.equal(post.author.name, 'MD Hasan Mahfuz');
  assert.ok(post.wordCount > 800);
  assert.match(post.image[0], /\/img\/blog\/how-to-choose/);
  assert.ok(ld(r.text).some((j) => j['@type'] === 'BreadcrumbList'));
  assert.match(r.text, /In this article/);
  assert.match(r.text, /<a href="\/verify">/);
  assert.match(r.text, /property="og:type" content="article"/);
  const views = (await db.one("SELECT views FROM posts WHERE slug = 'how-to-choose-ai-training-program-bangladesh'")).views;
  assert.ok(views >= 1);
});

test('admin writes, schedules and publishes an article with a cover upload', async () => {
  const page = await admin.get('/admin/posts');
  assert.match(page.text, /How to choose an AI training program/);
  assert.match(page.text, /scheduled/);
  const body = '## Why this matters\n\n' + 'Practical AI for teams in Dhaka. '.repeat(40) + '\n\n## Next steps\n\nSee [courses](/courses).';
  let r = await admin.postMultipart('/admin/posts', { title: 'Test article about AI in Dhaka', body, category: 'News', status: 'published', meta_desc: 'A test article.' }, { cover_file: { buffer: png(64, 36, [10, 120, 130]), filename: 'cover.png', type: 'image/png' } });
  assert.equal(r.status, 302);
  const p = await db.one("SELECT * FROM posts WHERE slug = 'test-article-about-ai-in-dhaka'");
  assert.ok(p);
  assert.match(p.cover, /^\/brand\/\d+$/);
  const pub = await new Client().get('/blog/test-article-about-ai-in-dhaka');
  assert.equal(pub.status, 200);
  assert.match(pub.text, /<h2 id="why-this-matters">/);
  // too short to publish
  r = await admin.postMultipart('/admin/posts', { title: 'Short one here', body: 'tiny', status: 'published' }, {});
  assert.equal(r.status, 400);
  // learners cannot reach the editor
  const anon = await new Client().get('/admin/posts');
  assert.notEqual(anon.status, 200);
});

test('blog appears in the sitemap, RSS feed, llms.txt, home page and navigation', async () => {
  const c = new Client();
  const sm = String((await c.get('/sitemap.xml')).text);
  assert.ok(sm.includes('<loc>https://mahfuzacademy.site/blog/how-to-choose-ai-training-program-bangladesh</loc>'));
  assert.ok(!sm.includes('corporate-ai-training-bangladesh'), 'scheduled article not in sitemap yet');
  const feed = String((await c.get('/blog/feed.xml')).text);
  assert.match(feed, /<rss version="2.0">/);
  assert.match(feed, /ai-tools-for-freelancers-bangladesh/);
  assert.match((await c.get('/llms.txt')).text, /## Articles/);
  const home = await c.get('/');
  assert.match(home.text, /href="\/blog"/);
  assert.match(home.text, /Practical <em class="hl">AI<\/em> guides/);
});
