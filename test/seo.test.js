'use strict';
/** Search engine and AI-assistant visibility: titles, canonical, structured data, sitemap, robots, llms.txt. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register } = require('./helpers');
const db = require('../src/db');
const { seed } = require('../scripts/seed');

test.before(async () => { await start(); await seed({ log: () => {} }); });
test.after(() => stop());

const ld = (html) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const types = (html) => ld(html).flatMap((j) => [].concat(j['@type']));

test('home page: keyword title, canonical, social tags, organization + FAQ structured data', async () => {
  const r = await new Client().get('/');
  assert.match(r.text, /<title>AI Training in Bangladesh \| Best AI Courses/);
  assert.match(r.text, /<link rel="canonical" href="https:\/\/mahfuzacademy\.site\/">/);
  assert.match(r.text, /<meta name="robots" content="index, follow/);
  assert.match(r.text, /property="og:image" content="https:\/\/mahfuzacademy\.site\//);
  const t = types(r.text);
  for (const k of ['EducationalOrganization', 'WebSite', 'FAQPage']) assert.ok(t.includes(k), k);
  assert.match(r.text, /Which is the best AI training center in Bangladesh\?/, 'FAQ is visible on the page too');
});

test('course page: Course schema with price in BDT, instance and breadcrumb', async () => {
  const c = await db.one("SELECT * FROM courses WHERE status = 'published' ORDER BY id LIMIT 1");
  const r = await new Client().get(`/courses/${c.slug}`);
  const course = ld(r.text).find((j) => j['@type'] === 'Course');
  assert.ok(course);
  assert.equal(course.name, c.title);
  assert.equal(course.offers[0].priceCurrency, 'BDT');
  assert.ok(course.hasCourseInstance[0].courseMode);
  assert.ok(types(r.text).includes('BreadcrumbList'));
  assert.match(r.text, new RegExp(`<link rel="canonical" href="https://mahfuzacademy\\.site/courses/${c.slug}">`));
  assert.match(r.text, /alt="[^"]+ – AI training by MahfuzAcademy"/);
});

test('landing page, trainer page and private pages', async () => {
  const c = new Client();
  let r = await c.get('/ai-training-bangladesh');
  assert.equal(r.status, 200);
  assert.match(r.text, /<title>Best AI Training Center in Bangladesh/);
  assert.match(r.text, /হাতে-কলমে এআই প্রশিক্ষণ/);
  r = await c.get('/trainer');
  assert.ok(types(r.text).includes('Person'));
  for (const p of ['/login', '/register', '/no-such-page']) {
    r = await c.get(p);
    assert.match(r.text, /<meta name="robots" content="noindex/, p);
    assert.doesNotMatch(r.text, /rel="canonical"/, p);
  }
  await register(c, { name: 'Seo Learner', email: `seo-${Date.now()}@test.local` });
  r = await c.get('/me');
  assert.match(r.text, /noindex/);
});

test('sitemap.xml, robots.txt and llms.txt', async () => {
  const c = new Client();
  let r = await c.get('/sitemap.xml');
  r.text = String(r.text);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /xml/);
  const course = await db.one("SELECT slug FROM courses WHERE status = 'published' LIMIT 1");
  assert.ok(r.text.includes(`<loc>https://mahfuzacademy.site/courses/${course.slug}</loc>`));
  assert.ok(r.text.includes('<loc>https://mahfuzacademy.site/ai-training-bangladesh</loc>'));
  assert.doesNotMatch(r.text, /\/admin|\/learn|\/me</);
  r = await c.get('/robots.txt');
  assert.match(r.text, /Sitemap: https:\/\/mahfuzacademy\.site\/sitemap\.xml/);
  assert.match(r.text, /User-agent: GPTBot/);
  assert.doesNotMatch(r.text, /admin/i);
  r = await c.get('/llms.txt');
  assert.match(r.text, /^# MahfuzAcademy/);
  assert.ok(r.text.includes(`/courses/${course.slug}`));
});
