'use strict';
/** Blog publishing queue (content/blog/*.md): approved articles are added once, on schedule, and pass the SEO checker. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start, stop, Client } = require('./helpers');
const db = require('../src/db');
const q = require('../src/blog-queue');
const { check } = require('../scripts/blog-check');

const art = (slug, date, review = 'approved', extra = '') => `---
title: "Test article ${slug} about AI for testing teams"
slug: ${slug}
publish_at: ${date}
review: ${review}
category: Tools
focus_keyword: AI for testing ${slug}
meta_title: "AI for testing ${slug}"
meta_desc: "A test description that is long enough for the checker and mentions AI for testing ${slug} in it."
excerpt: "A short excerpt about AI for testing teams in Bangladesh."
cover: /img/blog/ai-for-doctors-bangladesh.jpg
cover_alt: "Test cover image"
${extra}---
Body for ${slug}.

## Section

More text.`;

let dir;
test.before(async () => {
  await start();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bq-'));
  fs.writeFileSync(path.join(dir, '2026-01-01-live-one.md'), art('live-one', '2026-01-01'));
  fs.writeFileSync(path.join(dir, '2999-01-01-future-one.md'), art('future-one', '2999-01-01'));
  fs.writeFileSync(path.join(dir, '2026-01-02-pending-one.md'), art('pending-one', '2026-01-02', 'pending'));
  fs.writeFileSync(path.join(dir, '2026-01-02-ready-one.md'), art('ready-one', '2026-01-02', 'ready'));
  fs.writeFileSync(path.join(dir, '2026-01-03-broken.md'), 'no front matter');
  fs.writeFileSync(path.join(dir, 'LOG.md'), '# log');
});
test.after(async () => { fs.rmSync(dir, { recursive: true, force: true }); await stop(); });

test('parse reads front matter and body', () => {
  const a = q.parse(art('x', '2026-01-01'));
  assert.equal(a.meta.slug, 'x');
  assert.equal(a.meta.title, 'Test article x about AI for testing teams');
  assert.match(a.body, /^Body for x\./);
  assert.throws(() => q.parse('nope'), /front matter/);
  assert.equal(q.publishTime('2026-12-10'), '2026-12-10T03:00:00.000Z');
  assert.equal(q.publishTime('10-12-2026'), null);
});

test('sync adds approved articles once, keeps future ones hidden, skips pending and broken files', async () => {
  const added = await q.sync(db, dir);
  assert.deepEqual(added.sort(), ['future-one', 'live-one']);
  assert.equal(await db.one("SELECT id FROM posts WHERE slug = 'pending-one'"), undefined);
  assert.equal(await db.one("SELECT id FROM posts WHERE slug = 'ready-one'"), undefined, 'a reviewer-ready draft waits for the owner');
  const c = new Client();
  assert.equal((await c.get('/blog/live-one')).status, 200);
  assert.equal((await c.get('/blog/future-one')).status, 404);
  assert.doesNotMatch((await c.get('/blog')).text, /future-one/);
  // a second start adds nothing; an admin-deleted post is not re-added
  await db.run("DELETE FROM posts WHERE slug = 'live-one'");
  assert.deepEqual(await q.sync(db, dir), []);
  assert.equal(await db.one("SELECT id FROM posts WHERE slug = 'live-one'"), undefined);
});

test('every article in content/blog passes the SEO checker', () => {
  const files = q.list().map((a) => a.file);
  for (const f of files) {
    const errors = check(path.join(q.DIR, f)).filter(([lvl]) => lvl === 'ERROR');
    assert.deepEqual(errors, [], `${f}: ${errors.map((e) => e[1]).join('; ')}`);
  }
});

test('queued articles are published by the real app start', async () => {
  for (const a of q.list().filter((x) => !x.error && x.meta.review === 'approved')) {
    const p = await db.one('SELECT title, published_at FROM posts WHERE slug = ?', a.meta.slug);
    assert.ok(p, `${a.meta.slug} was not added on start`);
    assert.equal(new Date(p.published_at).toISOString(), q.publishTime(a.meta.publish_at));
  }
});
