'use strict';
const crypto = require('node:crypto');

const TZ = process.env.APP_TIMEZONE || 'Asia/Dhaka';
const IMG_BASE = 'https://www.hasanmahfuz.site/images/';

/** Today's date (YYYY-MM-DD) in the app time zone. */
function today(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function fmtDate(v) {
  if (!v) return '';
  if (v instanceof Date) return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(v);
  const s = String(v);
  const d = new Date(s.length === 10 ? s + 'T00:00:00Z' : s);
  if (Number.isNaN(d.getTime())) return s;
  return new Intl.DateTimeFormat('en-GB', { timeZone: s.length === 10 ? 'UTC' : TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

function fmtDateTime(v) {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}

function fmtRange(a, b) {
  if (!a) return '';
  if (!b || a === b) return fmtDate(a);
  return `${fmtDate(a)} – ${fmtDate(b)}`;
}

/** BDT amount formatting: 2500 -> "৳2,500"; 0 -> "Free". */
function money(n, { freeLabel = 'Free' } = {}) {
  const v = Number(n) || 0;
  if (v <= 0) return freeLabel;
  return '৳' + v.toLocaleString('en-IN');
}

function slugify(s, fallback = 'item') {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || fallback;
}

const randomToken = (n = 24) => crypto.randomBytes(n).toString('hex');
const isEmail = (s) => typeof s === 'string' && s.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(s);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
/** Bangladesh mobile (01XXXXXXXXX, optional +88). Empty is allowed (mobile is optional). */
function normPhone(s) {
  const v = String(s || '').replace(/[\s-]/g, '');
  if (!v) return '';
  const m = /^(?:\+?88)?(01[3-9]\d{8})$/.exec(v);
  return m ? m[1] : null;
}

function passwordVersion(hash) {
  return crypto.createHash('sha256').update(String(hash || '')).digest('hex').slice(0, 16);
}

/** Only same-site relative paths are allowed as redirect targets. */
function safeRedirect(to, fallback = '/me') {
  const s = String(to || '');
  if (!/^\/(?![\/\\])[^\s]*$/.test(s) || s.length > 300) return fallback;
  return s;
}

function baseUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

const int = (v, def = 0) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const lines = (v) => String(v || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

/** Image helper: absolute URLs and /local paths are used as-is; bare names come from hasanmahfuz.site. */
function img(name) {
  if (!name) return '/img/trainer.jpg';
  if (/^(https:\/\/|\/)/.test(name)) return name;
  return IMG_BASE + encodeURIComponent(name).replace(/%2F/g, '/');
}

function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Watermark on all view-only material, readers, previews and exams: the academy's own brand line. */
const WATERMARK = 'Md Hasan Mahfuz · 01847347832 · www.mahfuzacademy.site';
function watermark() {
  return WATERMARK;
}

/** WhatsApp number in international form without "+": "01847347832" / "+880 1847-347832" -> "8801847347832". */
function waNumber(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (/^01[3-9]\d{8}$/.test(d)) return `88${d}`;
  if (/^8801[3-9]\d{8}$/.test(d)) return d;
  if (/^\d{8,15}$/.test(d)) return d;
  return '';
}
/** Click-to-chat link that opens WhatsApp (app or web) with a pre-filled message. */
function waLink(number, text = '') {
  const n = waNumber(number);
  if (!n) return '';
  return `https://wa.me/${n}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

module.exports = { WATERMARK, waNumber, waLink, watermark, TZ, today, addDays, fmtDate, fmtDateTime, fmtRange, money, slugify, randomToken, isEmail, isDate, normPhone, passwordVersion, safeRedirect, baseUrl, int, clamp, str, lines, img, shuffle, esc };
