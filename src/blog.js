'use strict';
/**
 * Blog: articles written in a simple Markdown-style format (or HTML), rendered to safe HTML with
 * heading anchors, a table of contents, reading time and internal links that search engines follow.
 */
const util = require('./util');
const storage = require('./storage');

const esc = util.esc;
const slugId = (s) => String(s).toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';

/** Inline formatting on already-escaped text: **bold**, *italic*, `code`, [text](/internal or https://external). */
function inline(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) => {
      const u = url.replace(/&amp;/g, '&');
      if (/^\/(?!\/)[^\s"'<>]*$/.test(u)) return `<a href="${esc(u)}">${text}</a>`;
      if (/^https:\/\/[^\s"'<>]+$/.test(u)) return `<a href="${esc(u)}" target="_blank" rel="noopener">${text}</a>`;
      if (/^mailto:[^\s"'<>]+$/.test(u)) return `<a href="${esc(u)}">${text}</a>`;
      return text;
    });
}

/** Markdown subset: ## / ### headings, paragraphs, - and 1. lists, > quotes, --- rules, | tables |. */
function markdown(src) {
  const blocks = String(src || '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  const out = [];
  for (const raw of blocks) {
    const b = raw.trim();
    if (!b) continue;
    const lines = b.split('\n');
    let m;
    if ((m = /^(#{2,4})\s+(.+)$/.exec(b)) && lines.length === 1) {
      const lvl = m[1].length;
      out.push(`<h${lvl}>${inline(esc(m[2].trim()))}</h${lvl}>`);
    } else if (/^---+$/.test(b)) {
      out.push('<hr>');
    } else if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      out.push(`<ul>${lines.map((l) => `<li>${inline(esc(l.replace(/^\s*[-*]\s+/, '')))}</li>`).join('')}</ul>`);
    } else if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
      out.push(`<ol>${lines.map((l) => `<li>${inline(esc(l.replace(/^\s*\d+[.)]\s+/, '')))}</li>`).join('')}</ol>`);
    } else if (lines.every((l) => /^>\s?/.test(l))) {
      out.push(`<blockquote><p>${inline(esc(lines.map((l) => l.replace(/^>\s?/, '')).join(' ')))}</p></blockquote>`);
    } else if (lines.length >= 2 && lines.every((l) => /^\|.*\|$/.test(l.trim()))) {
      const rows = lines.filter((l) => !/^\|[\s:|-]+\|$/.test(l.trim())).map((l) => l.trim().slice(1, -1).split('|').map((c) => inline(esc(c.trim()))));
      const [head, ...body] = rows;
      out.push(`<div class="table-scroll"><table class="t"><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if ((m = /^(#{2,4})\s+(.+)$/.exec(lines[0]))) {
      // heading directly followed by text without a blank line
      out.push(markdown(lines[0]), markdown(lines.slice(1).join('\n')));
    } else {
      out.push(`<p>${inline(esc(lines.join(' ')))}</p>`);
    }
  }
  return out.join('\n');
}

/** Article HTML with ids on h2/h3 for the table of contents. */
function render(body) {
  const html = /^\s*</.test(body || '') ? storage.sanitizeHtml(body) : markdown(body);
  const toc = [];
  const used = new Set();
  const withIds = html.replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (m, lvl, inner) => {
    let id = slugId(inner);
    while (used.has(id)) id += '-2';
    used.add(id);
    toc.push({ id, level: Number(lvl), text: inner.replace(/<[^>]+>/g, '') });
    return `<h${lvl} id="${id}">${inner}</h${lvl}>`;
  });
  return { html: withIds, toc };
}

const plain = (body) => String(body || '').replace(/<[^>]+>/g, ' ').replace(/[#*>`|[\]()_-]+/g, ' ').replace(/\s+/g, ' ').trim();
const words = (body) => plain(body).split(' ').filter(Boolean).length;
const readingMinutes = (body) => Math.max(1, Math.round(words(body) / 220));
const excerptOf = (p) => p.excerpt || util.str(plain(p.body), 180);

const CATEGORIES = ['AI Skills', 'Freelancing', 'Healthcare', 'Government', 'Business', 'Prompting', 'Careers', 'News'];

module.exports = { markdown, render, readingMinutes, words, excerptOf, plain, slugId, CATEGORIES };
