#!/usr/bin/env node
'use strict';
/**
 * SEO and quality checks for a queued blog article (content/blog/*.md).
 *   node scripts/blog-check.js content/blog/2026-12-10-some-slug.md
 * Prints every check; exits 1 if any ERROR. Used by the blog-writer and blog-reviewer agents and by the tests.
 */
const fs = require('fs');
const path = require('path');
const q = require('../src/blog-queue');

const ROOT = path.join(__dirname, '..');
const INTERNAL = [/^\/$/, /^\/courses(\?[\w=&%-]*)?$/, /^\/courses\/[a-z0-9-]+$/, /^\/ai-training-bangladesh$/, /^\/trainer$/, /^\/contact(\?[\w=&%-]*)?$/, /^\/register$/, /^\/blog$/, /^\/blog\/[a-z0-9-]+$/, /^\/verify$/, /^\/store$/];
const AI_TELLS = ['delve', 'game-changer', 'game changer', "in today's fast-paced", 'unlock the power', 'unleash', 'revolutionize', 'seamlessly', 'ever-evolving', 'tapestry', 'in conclusion', 'it is important to note', 'navigating the', 'landscape of'];

function words(s) { return String(s).replace(/[#>*`|_-]/g, ' ').split(/\s+/).filter(Boolean); }

function check(file) {
  const out = [];
  const err = (m) => out.push(['ERROR', m]);
  const warn = (m) => out.push(['WARN', m]);
  const ok = (m) => out.push(['OK', m]);
  let a;
  try { a = q.parse(fs.readFileSync(file, 'utf8'), path.basename(file)); } catch (e) { err(e.message); return out; }
  const x = a.meta;
  const body = a.body;

  for (const k of q.REQUIRED) if (!x[k]) err(`front matter "${k}" is missing`);
  for (const k of Object.keys(x)) if (!q.FIELDS.includes(k)) warn(`unknown front matter field "${k}"`);
  if (x.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(x.slug)) err('slug must be lowercase words joined by hyphens');
  if (x.slug && x.slug.length > 70) warn(`slug is long (${x.slug.length} chars)`);
  if (x.publish_at && !q.publishTime(x.publish_at)) err('publish_at must be a date like 2026-12-10');
  if (x.review && !['pending', 'ready', 'approved', 'changes'].includes(x.review)) err('review must be pending, ready, approved or changes');
  if (path.basename(file) !== `${x.publish_at}-${x.slug}.md`) warn(`file name should be ${x.publish_at}-${x.slug}.md`);

  // unique slug and focus keyword across launch articles and the queue
  const seeds = require('../src/blog-articles');
  const others = q.list(path.dirname(file)).filter((o) => o.file !== path.basename(file) && !o.error);
  const taken = [...seeds.map((s) => s.slug), ...others.map((o) => o.meta.slug)];
  if (taken.includes(x.slug)) err(`slug "${x.slug}" is already used`);
  const kw = String(x.focus_keyword || '').toLowerCase();
  const kwTaken = [...seeds.map((s) => s.focus_keyword), ...others.map((o) => o.meta.focus_keyword)].map((k) => String(k || '').toLowerCase());
  if (kw && kwTaken.includes(kw)) err(`focus keyword "${x.focus_keyword}" is already targeted by another article (keyword cannibalisation)`);

  // lengths
  const len = (k, min, max) => { const n = String(x[k] || '').length; if (!n) return; if (n < min || n > max) err(`${k} is ${n} chars (want ${min}–${max})`); else ok(`${k} length ${n}`); };
  len('title', 30, 90); len('meta_title', 30, 60); len('meta_desc', 120, 160); len('excerpt', 80, 300); len('cover_alt', 15, 140);

  // focus keyword placement
  if (kw) {
    const has = (s) => String(s || '').toLowerCase().includes(kw);
    (has(x.title) || has(x.meta_title) ? ok : err)('focus keyword in title or meta_title');
    (has(x.meta_desc) ? ok : err)('focus keyword in meta_desc');
    (has(words(body).slice(0, 150).join(' ')) ? ok : err)('focus keyword in the first 150 words');
    (has(body.match(/^##\s.+$/gm)?.join(' ')) ? ok : warn)('focus keyword (or close variant) in at least one ## heading');
    const n = body.toLowerCase().split(kw).length - 1;
    if (n > 12) warn(`focus keyword appears ${n} times: reads as keyword stuffing`);
  }

  // body
  const wc = words(body).length;
  if (wc < 1000 || wc > 2200) err(`body is ${wc} words (want 1000–2200)`); else ok(`body ${wc} words`);
  const h2 = (body.match(/^##\s/gm) || []).length;
  if (h2 < 4) err(`only ${h2} ## headings (want 4+)`); else ok(`${h2} ## headings`);
  if (/^#\s/m.test(body)) err('do not use a single # heading in the body (the page title is the H1)');
  if (!/^##\s.*(FAQ|questions|প্রশ্ন)/im.test(body)) warn('no FAQ / common questions section');
  const links = [...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  const internal = links.filter((u) => u.startsWith('/'));
  const bad = internal.filter((u) => !INTERNAL.some((r) => r.test(u)));
  if (bad.length) err(`internal links to unknown pages: ${bad.join(', ')}`);
  if (internal.length < 3) err(`${internal.length} internal links (want 3+: a course page, /ai-training-bangladesh, another article)`); else ok(`${internal.length} internal links`);
  const blogLinks = internal.filter((u) => u.startsWith('/blog/')).map((u) => u.slice(6));
  const missingPosts = blogLinks.filter((s) => !taken.includes(s));
  if (missingPosts.length) err(`links to articles that do not exist: ${missingPosts.join(', ')}`);
  links.filter((u) => /^http:\/\//.test(u)).forEach((u) => err(`insecure link ${u} (use https)`));
  if (/lorem ipsum|\bTODO\b|\bTBD\b|\[insert/i.test(body)) err('placeholder text left in the body');
  const dashes = (body.match(/—/g) || []).length;
  if (dashes > 6) warn(`${dashes} em dashes: rewrite some sentences`);
  const tells = AI_TELLS.filter((t) => body.toLowerCase().includes(t));
  if (tells.length) warn(`AI-sounding phrases: ${tells.join(', ')}`);

  // cover image
  if (x.cover) {
    const p = path.join(ROOT, 'public', x.cover.replace(/^\//, ''));
    if (!x.cover.startsWith('/img/blog/')) err('cover must be under /img/blog/');
    else if (!fs.existsSync(p)) err(`cover file not found: public${x.cover}`);
    else { const kb = Math.round(fs.statSync(p).size / 1024); (kb > 350 ? err : ok)(`cover ${kb} KB${kb > 350 ? ' (want ≤ 350 KB)' : ''}`); }
  }
  return out;
}

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('usage: node scripts/blog-check.js content/blog/<file>.md ...'); process.exit(2); }
  let failed = false;
  for (const f of files) {
    console.log(`\n${f}`);
    for (const [lvl, m] of check(f)) { console.log(`  ${lvl.padEnd(5)} ${m}`); if (lvl === 'ERROR') failed = true; }
  }
  process.exit(failed ? 1 : 0);
}
module.exports = { check };
