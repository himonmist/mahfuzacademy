'use strict';
/**
 * Blog publishing queue. Articles live in content/blog/*.md as files the blog agents write and review.
 * Each file starts with a front-matter block:
 *
 *   ---
 *   title: ...
 *   slug: ...
 *   publish_at: 2026-12-10        (a Bangladesh date; the post goes live at 09:00 Asia/Dhaka that day)
 *   review: approved              (only approved articles are published)
 *   ...
 *   ---
 *   Markdown body (the blog's Markdown subset)
 *
 * On every start the app adds each approved article it has not added before. Posts dated in the future
 * stay hidden until their date, so one deploy can carry articles for the days ahead. Once added, the post
 * belongs to the admin: later edits to the file are ignored, and a post deleted in Admin → Blog is not re-added.
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'content', 'blog');
const FIELDS = ['title', 'slug', 'publish_at', 'review', 'category', 'focus_keyword', 'tags', 'meta_title', 'meta_desc', 'excerpt', 'cover', 'cover_alt', 'featured', 'reviewer_notes'];
const REQUIRED = ['title', 'slug', 'publish_at', 'review', 'category', 'focus_keyword', 'meta_title', 'meta_desc', 'excerpt', 'cover', 'cover_alt'];

/** Parses one article file. Returns { meta, body } or throws with a readable message. */
function parse(text, name = 'article') {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(String(text).replace(/^﻿/, ''));
  if (!m) throw new Error(`${name}: missing the --- front matter --- block`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`${name}: cannot read front matter line "${line}"`);
    let v = kv[2].trim();
    if (/^".*"$/.test(v)) v = v.slice(1, -1).replace(/\\"/g, '"');
    meta[kv[1]] = v;
  }
  return { meta, body: m[2].trim() };
}

/** 09:00 Asia/Dhaka (UTC+6) on a YYYY-MM-DD date, as an ISO timestamp. */
function publishTime(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const t = new Date(`${date}T03:00:00Z`);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

/** All article files in the queue, sorted by file name, each { file, meta, body, error }. */
function list(dir = DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md') && !/^[A-Z]/.test(f)).sort().map((file) => {
    try { return { file, ...parse(fs.readFileSync(path.join(dir, file), 'utf8'), file) }; } catch (e) { return { file, error: e.message }; }
  });
}

/** Adds approved, not-yet-added articles to the posts table. Returns the slugs added. */
async function sync({ one, run }, dir = DIR) {
  const added = [];
  for (const a of list(dir)) {
    if (a.error) { console.error('blog queue:', a.error); continue; }
    const x = a.meta;
    if (String(x.review).toLowerCase() !== 'approved') continue;
    const missing = REQUIRED.filter((k) => !x[k]);
    const when = publishTime(x.publish_at);
    if (missing.length || !when || !a.body) { console.error(`blog queue: ${a.file} skipped (missing ${missing.join(', ') || 'body or valid publish_at'})`); continue; }
    const key = `blog_q:${x.slug}`;
    if (await one('SELECT value FROM settings WHERE key = ?', key)) continue;
    if (!(await one('SELECT id FROM posts WHERE slug = ?', x.slug))) {
      await run(`INSERT INTO posts (title, slug, excerpt, body, cover, cover_alt, category, tags, meta_title, meta_desc, focus_keyword, status, featured, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
      x.title, x.slug, x.excerpt, a.body, x.cover, x.cover_alt, x.category, x.tags || '', x.meta_title, x.meta_desc, x.focus_keyword, x.featured === '1' ? 1 : 0, when);
      added.push(x.slug);
    }
    await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', key, new Date().toISOString());
  }
  if (added.length) console.log(`blog queue: added ${added.join(', ')}`);
  return added;
}

module.exports = { DIR, FIELDS, REQUIRED, parse, publishTime, list, sync };
