'use strict';
/**
 * File storage inside Postgres (Neon): files are split into 512 KB chunks in `file_chunks`.
 * There are no public file URLs. Files are streamed through the app after an access check, with HTTP
 * Range support (video seeking, PDF.js partial loading), "inline" disposition and no-store caching.
 * Large course videos are better hosted on YouTube (unlisted) / Vimeo / Bunny and added as embeds.
 */
const crypto = require('node:crypto');

const CHUNK = 512 * 1024;
const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 60);

const MIME = {
  pdf: 'application/pdf',
  video: 'video/mp4',
  image: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Real file type from magic bytes: pdf | video | image | docx | null. */
function sniffKind(buf) {
  if (!buf || buf.length < 8) return null;
  const head = buf.subarray(0, Math.min(buf.length, 2048));
  if (head.subarray(0, 1024).includes(Buffer.from('%PDF-'))) return 'pdf';
  const box = buf.subarray(4, 8).toString('latin1');
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) return 'video';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video'; // webm
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image'; // png
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image'; // jpeg
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image';
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04 && buf.includes(Buffer.from('word/'))) return 'docx';
  return null;
}

function imageMime(buf) {
  if (buf[0] === 0x89) return 'image/png';
  if (buf[0] === 0x52) return 'image/webp';
  return 'image/jpeg';
}

/** Allow-list HTML sanitiser for mammoth (docx) output. */
const ALLOWED = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'blockquote', 'img', 'a', 'sup', 'sub', 'span', 'hr', 'pre', 'code']);
function sanitizeHtml(html) {
  return String(html || '')
    .replace(/<(script|style|iframe|object|embed|svg|math|form|textarea|select|template)[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (m, tag, attrs) => {
      const t = tag.toLowerCase();
      if (!ALLOWED.has(t)) return '';
      if (m.startsWith('</')) return `</${t}>`;
      let keep = '';
      if (t === 'img') {
        const src = /\ssrc\s*=\s*"(data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+)"/i.exec(attrs);
        if (!src) return '';
        keep = ` src="${src[1]}" alt=""`;
      } else if (t === 'a') {
        const href = /\shref\s*=\s*"(https?:\/\/[^"<>\s]+)"/i.exec(attrs);
        keep = href ? ` href="${href[1]}" target="_blank" rel="noopener noreferrer nofollow"` : '';
      } else if (t === 'td' || t === 'th') {
        const span = /\s(colspan|rowspan)\s*=\s*"(\d{1,2})"/gi;
        let s;
        while ((s = span.exec(attrs))) keep += ` ${s[1].toLowerCase()}="${s[2]}"`;
      }
      return `<${t}${keep}>`;
    });
}

/** YouTube / Vimeo / Bunny Stream embeds only. */
function embedUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const h = u.hostname.replace(/^www\./, '');
  let id = null;
  if (h === 'youtube.com' || h === 'm.youtube.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (/^\/(?:embed|shorts|live)\/([\w-]{6,20})/.exec(u.pathname) || [])[1];
  if (h === 'youtu.be') id = u.pathname.slice(1);
  if (h === 'youtube-nocookie.com') id = (/^\/embed\/([\w-]{6,20})/.exec(u.pathname) || [])[1];
  if (id && /^[\w-]{6,20}$/.test(id)) return `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1`;
  if (h === 'vimeo.com' || h === 'player.vimeo.com') {
    const v = /(\d{5,12})/.exec(u.pathname);
    if (v) return `https://player.vimeo.com/video/${v[1]}?dnt=1`;
  }
  if (h === 'iframe.mediadelivery.net' && /^\/(embed|play)\/\d+\/[\w-]+$/.test(u.pathname)) return `https://iframe.mediadelivery.net${u.pathname.replace('/play/', '/embed/')}`;
  return null;
}

/**
 * Saves an uploaded buffer after checking its real type.
 * opts: { allowed: ['pdf','video','docx','image'], scope: 'content'|'submission'|'cover', ownerUserId }
 * Returns { id, kind } or { error }.
 */
async function saveFile(buf, originalName, opts = {}) {
  const { tx } = require('./db');
  const allowed = opts.allowed || ['pdf', 'video', 'docx'];
  if (!buf || !buf.length) return { error: 'The file is empty.' };
  if (buf.length > MAX_MB * 1024 * 1024) return { error: `The file is larger than ${MAX_MB} MB.` };
  const kind = sniffKind(buf);
  if (!kind || !allowed.includes(kind)) return { error: `This file type is not allowed. Allowed: ${allowed.map((k) => k.toUpperCase()).join(', ')}.` };
  let html = null;
  if (kind === 'docx') {
    try {
      const mammoth = require('mammoth');
      html = sanitizeHtml((await mammoth.convertToHtml({ buffer: buf })).value);
    } catch {
      return { error: 'This Word document could not be read. Please save it again as .docx or upload a PDF.' };
    }
  }
  const mime = kind === 'image' ? imageMime(buf) : kind === 'video' && buf[0] === 0x1a ? 'video/webm' : MIME[kind];
  const name = String(originalName || 'file').replace(/[^\w.\- ()]+/g, '_').slice(0, 120);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const id = await tx(async (t) => {
    const fid = await t.insert('INSERT INTO files (name, mime, kind, size_bytes, sha256, html, scope, owner_user_id) VALUES (?,?,?,?,?,?,?,?)',
      name, mime, kind, buf.length, sha, html, opts.scope || 'content', opts.ownerUserId || null);
    for (let i = 0, seq = 0; i < buf.length; i += CHUNK, seq++) {
      await t.run('INSERT INTO file_chunks (file_id, seq, data) VALUES (?,?,?)', fid, seq, buf.subarray(i, i + CHUNK));
    }
    return fid;
  });
  return { id, kind };
}

async function fileMeta(id) {
  return require('./db').one('SELECT id, name, mime, kind, size_bytes, html, scope, owner_user_id FROM files WHERE id = ?', id);
}

/** Streams a stored file (with Range support) as an inline, non-cacheable response. */
async function streamFile(file, req, res, { download = false } = {}) {
  const { all } = require('./db');
  const size = Number(file.size_bytes);
  let start = 0;
  let end = size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1; }
    else { start = Math.max(0, size - Number(range[2])); }
    // keep each response bounded (memory / proxy limits)
    end = Math.min(end, start + 4 * 1024 * 1024 - 1);
    if (start > end || start >= size) { res.status(416).set('Content-Range', `bytes */${size}`).end(); return; }
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
  } else if (size > 8 * 1024 * 1024 && file.kind === 'video') {
    end = 4 * 1024 * 1024 - 1;
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.set({
    'Content-Type': file.mime,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store, max-age=0',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(file.name)}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  const first = Math.floor(start / CHUNK);
  const last = Math.floor(end / CHUNK);
  const rows = await all('SELECT seq, data FROM file_chunks WHERE file_id = ? AND seq BETWEEN ? AND ? ORDER BY seq', file.id, first, last);
  for (const r of rows) {
    const buf = Buffer.from(r.data);
    const off = r.seq * CHUNK;
    const s = Math.max(0, start - off);
    const e = Math.min(buf.length, end - off + 1);
    if (e > s) res.write(buf.subarray(s, e));
  }
  res.end();
}

async function deleteFile(id) {
  if (id) await require('./db').run('DELETE FROM files WHERE id = ?', id);
}

/** Whole stored file as a Buffer (small files only, e.g. logos), or null. */
async function readFile(id, maxBytes = 3 * 1024 * 1024) {
  if (!id) return null;
  const { one, all } = require('./db');
  const f = await one('SELECT id, size_bytes FROM files WHERE id = ?', id);
  if (!f || Number(f.size_bytes) > maxBytes) return null;
  const rows = await all('SELECT data FROM file_chunks WHERE file_id = ? ORDER BY seq', id);
  return Buffer.concat(rows.map((r) => Buffer.from(r.data)));
}

/** PNG or JPEG only (what the PDF renderer can embed). */
const isPngOrJpeg = (b) => Boolean(b && b.length > 8 && ((b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)));

/** Lesson text: sanitized HTML, or plain text with line breaks. */
function lessonHtml(body) {
  if (!body) return '';
  return /<[a-z][\s\S]*>/i.test(body) ? sanitizeHtml(body) : require('./util').esc(body).replace(/\n/g, '<br>');
}

module.exports = { readFile, isPngOrJpeg, lessonHtml, CHUNK, MAX_MB, sniffKind, sanitizeHtml, embedUrl, saveFile, fileMeta, streamFile, deleteFile };
