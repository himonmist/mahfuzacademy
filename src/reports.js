'use strict';
/**
 * Course reports in the SICIP-BACCO format, as Excel workbooks:
 *   1. Training Calendar (TD-10): header block, then Day 1..N in pages of 12 / 16 / 16 rows with Key Notes.
 *   2. Synopsis of Training Calendar: class counts, key dates, holidays and the signature blocks.
 * Rows are filled from the course itself (class titles, dates, venue, lesson headings) and from the
 * report settings saved on the course (batch details, per-day overrides), so the report stays current.
 */
const { Workbook } = require('./xlsx');
const { one, all } = require('./db');
const storage = require('./storage');
const util = require('./util');

const DEFAULT_METHOD = 'Lecture, demonstration, hands-on practice';
const DEFAULT_TOOLS = 'Multimedia, laptop, internet, AI tools';
const META_FIELDS = ['program_title', 'course_name', 'td_code', 'batch_code', 'ti_name', 'batch_id', 'batch_creation_date', 'batch_enrollment_date',
  'lead_trainer', 'associate_trainer', 'location', 'batch_time', 'concept_classes', 'practical_classes', 'lab_classes', 'mock_sessions', 'fa_count',
  'fa1_date', 'fa2_date', 'fa3_date', 'final_date', 'tms_enrollment_date', 'fa1_report_date', 'fa2_report_date', 'fa3_report_date',
  'quarter', 'holidays', 'key_notes', 'default_method', 'default_tools', 'left_logo', 'right_logo', 'days_total', 'competence'];
const DAY_FIELDS = ['module_id', 'module_name', 'date', 'outcomes', 'location', 'method', 'tools', 'competence'];

const parseMeta = (s) => { try { const m = JSON.parse(s || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; } };

/** "SICIP-BACCO Program (Phase-1) AI-Driven Freelancers" -> program + course name. */
function splitTitle(title) {
  const m = /^(.*?\((?:phase|batch)[^)]*\))\s*[-:–]?\s*(.+)$/i.exec(String(title || ''));
  return m ? { program: m[1].trim(), course: m[2].trim() } : { program: String(title || ''), course: String(title || '') };
}

const strip = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const GENERIC = /^(overview|introduction|summary|key terms|notes?|recap|wrap[- ]?up|homework|resources|reading|references|session flow.*|differentiation.*)$/i;

/** Report data: course, settings (with defaults) and one row per training day. */
async function data(courseId, { ignoreSaved = false } = {}) {
  const c = await one('SELECT * FROM courses WHERE id = ?', courseId);
  if (!c) return null;
  const meta = ignoreSaved ? {} : parseMeta(c.report_meta);
  const names = splitTitle(c.title);
  const [mods, items, brands] = await Promise.all([
    all('SELECT id, title, description, day_no, release_at, position FROM modules WHERE course_id = ? ORDER BY COALESCE(day_no, 100000), position, id', courseId),
    all('SELECT module_id, title, body, kind, published FROM items WHERE course_id = ? ORDER BY position, id', courseId),
    all("SELECT 'sponsor' AS src, name, logo_id FROM course_sponsors WHERE course_id = ? AND logo_id IS NOT NULL ORDER BY position, id", courseId),
  ]);
  if (c.organizer_logo_id) brands.unshift({ src: 'organizer', name: c.organizer_name || 'Organizer', logo_id: c.organizer_logo_id });
  const byModule = new Map();
  const flowByModule = new Map();
  for (const it of items) {
    if (Number(it.published) !== 1) { flowByModule.set(it.module_id, (flowByModule.get(it.module_id) || '') + (it.body || '')); continue; }
    if (!byModule.has(it.module_id)) byModule.set(it.module_id, []);
    byModule.get(it.module_id).push(it);
  }

  const pick = (re) => (brands.find((b) => re.test(b.name || '')) || {}).logo_id;
  const s = {
    program_title: names.program || 'SICIP-BACCO Program (Phase-1)',
    course_name: names.course ? `${names.course.replace(/\s+course$/i, '')} Course` : c.title,
    td_code: 'TD-10', batch_code: '', ti_name: c.organizer_name || '', batch_id: '', batch_creation_date: '', batch_enrollment_date: '',
    lead_trainer: c.instructor_name || 'MD Hasan Mahfuz', associate_trainer: '', location: c.venue || '', batch_time: c.schedule_text || '',
    concept_classes: '', practical_classes: '', lab_classes: '', mock_sessions: '', fa_count: '',
    fa1_date: '', fa2_date: '', fa3_date: '', final_date: '', tms_enrollment_date: '', fa1_report_date: '', fa2_report_date: '', fa3_report_date: '',
    quarter: '', holidays: '', key_notes: '', default_method: DEFAULT_METHOD, default_tools: DEFAULT_TOOLS,
    left_logo: '', right_logo: '', // empty = the official SICIP / BACCO logos from the templates
    days_total: '', competence: '',
  };
  for (const k of META_FIELDS) if (meta[k] !== undefined && meta[k] !== null && meta[k] !== '') s[k] = meta[k];

  const dayMeta = meta.days || {};
  const seen = new Map();
  for (const m of mods) {
    const no = Number(m.day_no) || null;
    if (!no || seen.has(no)) continue;
    seen.set(no, m);
  }
  const maxDay = Math.max(0, ...seen.keys());
  const total = Number(s.days_total) || Math.max(maxDay, Number(c.total_classes) || 0, 1);
  const days = [];
  for (let d = 1; d <= total; d++) {
    const m = seen.get(d);
    const desc = m ? strip(m.description) : '';
    const modMatch = /module\s*([0-9]+[a-z]?|[ivx]+)\s*[:.\-–]?\s*([^|·•,;]*)/i.exec(desc);
    const title = m ? m.title.replace(/^(class|day|session)\s*\d+\s*[:.\-–]\s*/i, '').trim() : '';
    const heads = [];
    for (const it of byModule.get(m && m.id) || []) {
      for (const h of String(it.body || '').matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/gi)) { const t = strip(h[1]); if (t && !GENERIC.test(t) && !heads.includes(t)) heads.push(t); }
      if (!it.body && it.kind !== 'text' && !heads.includes(it.title)) heads.push(it.title);
    }
    const o = dayMeta[d] || {};
    const flow = sessionFlow((flowByModule.get(m && m.id) || '') + (byModule.get(m && m.id) || []).map((it) => it.body || '').join(''));
    const hoursM = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i.exec(desc);
    const moduleName = o.module_name || (modMatch && modMatch[2].trim() ? modMatch[2].trim() : title);
    days.push({
      day: d,
      module_id: o.module_id || (modMatch ? `M-${String(modMatch[1]).toUpperCase().padStart(2, '0')}` : ''),
      module_name: o.module_name || (modMatch && modMatch[2].trim() ? modMatch[2].trim() : title),
      date: o.date || (m && m.release_at ? String(m.release_at).slice(0, 10) : ''),
      outcomes: o.outcomes || (heads.length ? heads.slice(0, 4).join('; ') : title),
      location: o.location || s.location,
      method: o.method || s.default_method,
      tools: o.tools || s.default_tools,
      has_module: Boolean(m),
      title,
      competence: o.competence || s.competence || moduleName,
      objectives: o.outcomes ? o.outcomes.split(/\s*[;\n]\s*/).filter(Boolean) : (heads.length ? heads.slice(0, 8) : (title ? [title] : [])),
      hours: hoursM ? Number(hoursM[1]) : null,
      time: flow.time,
      flow: flow.rows,
    });
  }
  const dated = days.filter((d) => d.date).map((d) => d.date).sort();
  const holidays = String(s.holidays || '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[0]).map(([name, n]) => ({ name, days: n || '' }));
  return { course: c, s, days, holidays, start: dated[0] || '', end: dated[dated.length - 1] || '', brands };
}

/** Trainer guide "Session flow (9:00 AM - 2:00 PM)" table -> { time, rows: [{ text, min, method, aids }] }. */
function sessionFlow(html) {
  const h = /<h3[^>]*>\s*(session flow[\s\S]*?)<\/h3>([\s\S]*?)(?=<h3|$)/i.exec(String(html || ''));
  if (!h) return { time: '', rows: [] };
  const tm = /\(([^)]*\d[^)]*)\)/.exec(strip(h[1]));
  const table = /<table[\s\S]*?<\/table>/i.exec(h[2]);
  const rows = [];
  if (table) {
    const trs = [...table[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => strip(c[1])));
    let cols = { min: 1, text: 2, method: -1, aids: -1 };
    if (trs.length && trs[0].some((c) => /^(min|mins|minutes|duration|time \(min\))$|activity|topic|content/i.test(c))) {
      const hd = trs.shift().map((c) => c.toLowerCase());
      const find = (re) => hd.findIndex((c) => re.test(c));
      cols = { min: find(/^min|duration|minutes/), text: find(/activity|topic|content|teaching point|session/), method: find(/method/), aids: find(/aid|material|resource|tool/) };
      if (cols.text < 0) cols.text = hd.length > 2 ? 2 : hd.length - 1;
    }
    for (const r of trs) {
      const text = r[cols.text] || r.filter(Boolean).slice(-1)[0] || '';
      if (!text) continue;
      const min = Number((/(\d+)/.exec(r[cols.min] || '') || [])[1]) || null;
      rows.push({ text, min, method: cols.method >= 0 ? r[cols.method] : '', aids: cols.aids >= 0 ? r[cols.aids] : '' });
    }
  }
  return { time: tm ? tm[1].trim() : '', rows };
}

/** Teaching method and aids for one lesson step, guessed from what happens in it. */
function stepStyle(text) {
  const t = String(text).toLowerCase();
  if (/\b(break|lunch|prayer|tea)\b/.test(t)) return { method: 'Break', aids: '-' };
  if (/quiz|test|assessment|mcq|exam/.test(t)) return { method: 'Quiz', aids: 'LMS quiz, laptop' };
  if (/practi|hands[- ]on|exercise|\blab\b|build|create|workshop|assignment|task|project/.test(t)) return { method: 'Hands-on practice', aids: 'Laptop, internet, AI tools' };
  if (/group|pair|team/.test(t)) return { method: 'Group work', aids: 'Laptop, worksheet' };
  if (/demo|walkthrough|show|live/.test(t)) return { method: 'Demo', aids: 'Multimedia projector, laptop' };
  if (/discuss|q ?& ?a|question|reflect|icebreaker|share|recap|review|wrap|feedback|introduc|welcome/.test(t)) return { method: 'Discussion', aids: 'Whiteboard, marker' };
  return { method: 'Lecture', aids: 'Multimedia projector, slides' };
}

/** Rows of the TD-11 lesson plan for one day. */
function lessonSteps(day) {
  if (day.flow.length) {
    return day.flow.map((r) => { const g = stepStyle(r.text); return { text: r.text, min: r.min, method: r.method || g.method, aids: r.aids || g.aids }; });
  }
  const pts = day.objectives.length ? day.objectives : [];
  const total = (day.hours || 0) * 60;
  const each = total && pts.length ? Math.max(5, Math.round(total / pts.length / 5) * 5) : null;
  return pts.map((text) => { const g = stepStyle(text); return { text, min: each, method: g.method, aids: g.aids }; });
}

/** Saves report settings from the form body (top-level fields and per-day overrides). */
function metaFromBody(b, current) {
  const meta = parseMeta(current);
  for (const k of META_FIELDS) meta[k] = util.str(b[k], k === 'holidays' || k === 'key_notes' ? 2000 : 200);
  const days = {};
  for (const [key, v] of Object.entries(b)) {
    const m = new RegExp(`^d(\\d{1,3})_(${DAY_FIELDS.join('|')})$`).exec(key);
    if (!m || !util.str(v)) continue;
    (days[m[1]] = days[m[1]] || {})[m[2]] = util.str(v, 500);
  }
  meta.days = days;
  return JSON.stringify(meta);
}

// ---------- Excel (laid out like the official TD-10 and TD-11 files) ----------
const path = require('path');
const fs = require('fs');

const TNR = 'Times New Roman';
const THIN = { style: 'thin', color: { argb: 'FF000000' } };
const MED = { style: 'medium', color: { argb: 'FF000000' } };
const BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };
const EMU_PX = 9525;
const fmt = (d) => (d ? util.fmtDate(d) : '');
const OFFICIAL = { sicip: path.join(__dirname, 'report-assets', 'sicip.png'), bacco: path.join(__dirname, 'report-assets', 'bacco.jpg') };

function imageSize(buf) {
  if (buf[0] === 0x89) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return { w: 300, h: 100 };
}

/** A logo chosen on the reports page, or the official SICIP / BACCO logo. */
async function loadLogo(wb, id, official) {
  let buf = id ? await storage.readFile(Number(id)) : null;
  if (!buf || !storage.isPngOrJpeg(buf)) buf = fs.readFileSync(official);
  return { id: wb.addImage({ buffer: buf, extension: buf[0] === 0x89 ? 'png' : 'jpeg' }), ...imageSize(buf) };
}

/** Logo scaled to fit a box (EMU offsets inside cell col,row), centred vertically in the box. */
function placeLogo(ws, logo, col, row, colOff, rowOff, boxW, boxH) {
  const k = Math.min(boxW / logo.w, boxH / logo.h);
  const w = Math.round(logo.w * k); const h = Math.round(logo.h * k);
  ws.addImage(logo.id, { tl: { col, row, colOff, rowOff: rowOff + Math.round(((boxH - h) / 2) * EMU_PX) }, ext: { width: w, height: h } });
}

/** Sheet helper: merged cells with font, alignment, borders, and row heights that grow to fit wrapped text. */
function writer(ws, widths) {
  const need = new Map();
  const colPx = (i) => Math.floor(widths[i] * 7 + 5);
  const L = (c) => c.charCodeAt(0) - 64;
  const api = {
    ws,
    height(r, h) { ws.getRow(r).height = h; },
    put(range, value, o = {}) {
      const [a, b] = range.split(':');
      const s = /^([A-Z])(\d+)$/.exec(a); const e = /^([A-Z])(\d+)$/.exec(b || a);
      const c1 = L(s[1]); const c2 = L(e[1]); const r1 = Number(s[2]); const r2 = Number(e[2]);
      if (b && b !== a) ws.mergeCells(range);
      const cell = ws.getCell(a);
      const size = o.size || 12;
      cell.value = value;
      cell.font = { name: o.font || TNR, size, bold: Boolean(o.bold), italic: Boolean(o.italic), underline: Boolean(o.underline) };
      cell.alignment = { horizontal: o.align || 'center', vertical: o.valign || 'middle', wrapText: o.wrap !== false };
      const sides = o.border === undefined ? 'LRTB' : o.border;
      const st = o.medium ? MED : THIN;
      if (sides) {
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const x = ws.getCell(r, c);
            x.border = { ...(x.border || {}), ...(sides.includes('T') && r === r1 ? { top: st } : {}), ...(sides.includes('B') && r === r2 ? { bottom: st } : {}), ...(sides.includes('L') && c === c1 ? { left: st } : {}), ...(sides.includes('R') && c === c2 ? { right: st } : {}) };
          }
        }
      }
      if (r1 === r2 && o.fit !== false && value !== null && value !== undefined && value !== '') {
        const text = value.richText ? value.richText.map((t) => t.text).join('') : String(value);
        let px = 0; for (let c = c1; c <= c2; c++) px += colPx(c - 1);
        const perLine = Math.max(4, Math.floor((px - 6) / (size * 0.62)));
        const lines = text.split('\n').reduce((n, ln) => n + Math.max(1, Math.ceil(ln.length / perLine)), 0);
        need.set(r1, Math.max(need.get(r1) || 0, lines * size * 1.17 + 3));
      }
      return cell;
    },
    /** Applies the rows' base heights, raised where text needs more room. */
    fit(r, base) { ws.getRow(r).height = Math.min(409, Math.max(base, Math.ceil(need.get(r) || 0))); },
  };
  return api;
}

function newSheet(wb, name, widths, page) {
  const ws = wb.addWorksheet(name, { pageSetup: { paperSize: 9, orientation: 'landscape', ...page }, views: [{ showGridLines: false }] });
  ws.columns = widths.map((width, i) => ({ width, hidden: page.hidden && page.hidden.includes(i) }));
  ws.properties.defaultRowHeight = 15;
  return ws;
}

// ----- TD-10 Training Calendar (pages of 12 / 16 / 16 days, then the synopsis) -----
const CAL_W = [12, 16, 9.4, 13.5, 34, 18, 18, 18]; // template order; text columns wider so 16 days still fit an A4 landscape page
const HEADS = ['Module-ID', 'Module Name', 'Training Days', 'Training Date', 'Elements/Learning Outcomes', 'Training Location', 'Teaching Method', 'Teaching tools(aid)'];

/** Logos and the boxed program title above pages 2, 3 and the synopsis. */
function smallHeader(w, r, d, logos) {
  w.height(r, 38.25); w.height(r + 1, 38.25);
  w.put(`A${r}:H${r + 1}`, '', { border: 'B' });
  placeLogo(w.ws, logos.left, 0, r - 1, 114300, 0, 139, 70);
  placeLogo(w.ws, logos.right, 6, r - 1, 349250, 12700 * 10, 137, 50);
  w.ws.addTextBox({ tl: { col: 1, row: r - 1, colOff: 495300, rowOff: 12700 * 14 }, ext: { width: 488, height: 50 }, text: d.s.program_title, font: { name: 'Calibri', size: 18, bold: true, italic: true } });
  return r + 2;
}

function calendarPages(wb, ws, d, logos) {
  const w = writer(ws, CAL_W);
  const pages = [];
  let r = 1;
  // page 1 header
  w.height(1, 47);
  w.put('A1:H1', d.s.program_title, { bold: true, size: 20 });
  placeLogo(ws, logos.left, 0, 0, 200025, 66675, 152, 46);
  placeLogo(ws, logos.right, 6, 0, 428625, 66675, 137, 46);
  w.put('A2', d.s.td_code, { bold: true });
  w.put('B2:G2', `Training Calendar for ${d.s.course_name}`, { bold: true });
  w.put('H2', 'Page-1', { bold: true });
  w.fit(2, 18);
  w.put('A3:H3', '', { border: 'LRTB' }); w.height(3, 12);
  const left = [['TI Name:', d.s.ti_name], ['Batch ID :', d.s.batch_id], ['Batch Creation Date:', fmt(d.s.batch_creation_date)], ['Batch Enrollment Date:', fmt(d.s.batch_enrollment_date)], ['Lead Trainer:', d.s.lead_trainer]];
  const right = [['Location:', d.s.location], ['Batch Time:', d.s.batch_time], ['Batch Start Date:', fmt(d.start)], ['Batch End Date:', fmt(d.end)], ['Associate Trainer:', d.s.associate_trainer]];
  for (let i = 0; i < 5; i++) {
    r = 4 + i;
    w.put(`A${r}:B${r}`, left[i][0], { bold: true, align: 'right' });
    w.put(`C${r}:E${r}`, left[i][1], { align: 'left', size: 11 });
    w.put(`F${r}:G${r}`, right[i][0], { bold: true, align: 'right' });
    w.put(`H${r}`, right[i][1], { size: 10 });
    w.fit(r, i === 0 ? 16.5 : 15);
  }
  w.height(9, 10.5);
  r = 10;
  const chunks = [d.days.slice(0, 12)];
  for (let i = 12; i < d.days.length; i += 16) chunks.push(d.days.slice(i, i + 16));
  chunks.forEach((rows, idx) => {
    const top = idx === 0 ? 1 : r;
    if (idx > 0) {
      r = smallHeader(w, r, d, logos);
      w.put(`A${r}:G${r}`, `Training Calendar for ${d.s.course_name}`, { bold: true });
      w.put(`H${r}`, `Page-${idx + 1}`, { bold: true });
      w.fit(r, 18); r++;
      w.height(r, 6); r++;
    }
    w.put(`A${r}:H${r}`, 'Competency As Per Competency Standard (CS)', { bold: true });
    w.fit(r, 15.5); r++;
    HEADS.forEach((h, i) => w.put(`${'ABCDEFGH'[i]}${r}`, h, { bold: true }));
    w.fit(r, 30); r++;
    for (const x of rows) {
      const vals = [x.module_id, x.module_name, `Day-${x.day}`, fmt(x.date), x.outcomes, x.location, x.method, x.tools];
      vals.forEach((v, i) => w.put(`${'ABCDEFGH'[i]}${r}`, v, { bold: i === 0 || i === 2, size: [11, 10, 12, 11, 10, 10, 10, 10][i], align: i === 1 || i === 4 ? 'left' : 'center' }));
      w.fit(r, 24.75); r++;
    }
    w.height(r, 6.75); r++;
    const label = idx === 0 ? 'Key Notes:' : 'Key Note:';
    const notes = idx === chunks.length - 1 ? d.s.key_notes : '';
    w.put(`A${r}:H${r}`, { richText: [{ text: `${label}\n`, font: { name: TNR, bold: true, underline: true, size: 12 } }, { text: notes || '', font: { name: TNR, size: 11 } }] }, { align: 'left', valign: 'top', border: 'T', size: 12 });
    w.fit(r, idx === 0 ? 64 : 46.5);
    pages.push([top, r]);
    ws.getRow(r).addPageBreak();
    r++;
  });
  return { r, pages };
}

function synopsisPage(ws, d, logos, start) {
  const w = writer(ws, CAL_W);
  let r = smallHeader(w, start, d, logos);
  w.height(r, 4.5); r++;
  w.put(`A${r}:H${r}`, `Synopsys of Training Calendar for Batch of ${d.s.course_name}${d.s.batch_code ? ` (${d.s.batch_code})` : ''}`, { bold: true });
  w.fit(r, 15); r++;
  w.height(r, 12.75); r++;
  const total = d.days.length;
  w.put(`B${r}`, `Total Class: ${two(total)}`, { bold: true, border: 'LTB', medium: true });
  w.put(`C${r}:D${r}`, `Concept Class: ${two(d.s.concept_classes)}`, { border: 'TB', medium: true });
  w.put(`E${r}:H${r}`, `Practical Class: ${two(d.s.practical_classes)}    Computer Lab: ${two(d.s.lab_classes)}    Mock Session: ${two(d.s.mock_sessions)}    Formative Assessment: ${two(d.s.fa_count)}`, { border: 'RTB', medium: true, align: 'left' });
  w.fit(r, 24); r++;
  w.height(r, 12.75); r++;
  const left = [['Class Start (Orientation) Date:', fmt(d.start)], ['Formative Assessment (FA)-1  Date:', fmt(d.s.fa1_date)], ['Formative Assessment (FA)-2  Date:', fmt(d.s.fa2_date)], ['Formative Assessment (FA)-3  Date:', fmt(d.s.fa3_date)], ['Class End Date:', fmt(d.end)]];
  const right = [['TMS Enrollment Date:', fmt(d.s.tms_enrollment_date)], ['FA-1 Report Sending Date to PIU:', fmt(d.s.fa1_report_date)], ['FA-2 Report Sending Date to PIU:', fmt(d.s.fa2_report_date)], ['FA-3 Report Sending Date to PIU:', fmt(d.s.fa3_report_date)], ['Final (Summative ) Assessment Date:', fmt(d.s.final_date)]];
  for (let i = 0; i < 5; i++) {
    w.put(`A${r}:C${r}`, left[i][0], { bold: true, align: 'right' });
    w.put(`D${r}`, left[i][1], { bold: true, size: 11 });
    w.put(`F${r}:G${r}`, right[i][0], { bold: true, align: 'right' });
    w.put(`H${r}`, right[i][1], { size: 11 });
    w.fit(r, 20); r++;
  }
  w.height(r, 12.75); r++;
  const hol = d.holidays.length ? d.holidays : [{ name: '', days: '' }, { name: '', days: '' }];
  const h0 = r;
  w.put(`E${r}`, 'Name of Holiday');
  w.put(`F${r}:H${r}`, 'No of days');
  w.fit(r, 15); r++;
  for (const h of hol) { w.put(`E${r}`, h.name, { size: 11 }); w.put(`F${r}:H${r}`, h.days, { size: 11 }); w.fit(r, 15); r++; }
  w.put(`B${h0}:D${r - 1}`, `Holidays in Quarter- ${d.s.quarter || ''}`.trim(), { fit: false });
  w.height(r, 12.75); r++;
  w.put(`A${r}:H${r}`, 'Prepared By', { bold: true, underline: true, border: 'LRT' });
  w.height(r, 15.5); r++;
  w.put(`A${r}:D${r}`, `${d.s.lead_trainer || 'Lead Trainer Name'}\nLead Trainer\n${d.s.ti_name || 'TI Name'}`, { bold: true, border: 'LB', valign: 'bottom' });
  w.put(`E${r}`, '', { border: 'B' });
  w.put(`F${r}:H${r}`, `${d.s.associate_trainer || 'Associate Trainer Name'}\nAssociate Trainer\n${d.s.ti_name || 'TI Name'}`, { bold: true, border: 'RB', valign: 'bottom' });
  w.fit(r, 65.5); r++;
  w.height(r, 8); r++;
  const sig = [['A', 'B', 'Checked By', `Center-In-Charge\n${d.s.ti_name || 'TI Name'}`],
    ['C', 'D', 'Reviewed By', 'Asst. Coordinator\n(Training Assessment & Monitoring)\nSICIP-BACCO Program PIU'],
    ['E', 'F', 'Forwarded By', 'Coordinator\n(Training Assessment & Monitoring)\nSICIP-BACCO Program PIU'],
    ['G', 'H', 'Approved By', 'Chief Coordinator\nSICIP-BACCO Program PIU']];
  sig.forEach(([a, b, label], i) => w.put(`${a}${r}:${b}${r}`, label, { underline: true, border: `T${i === 0 ? 'L' : ''}${i === 3 ? 'R' : ''}` }));
  w.height(r, 22.5); r++;
  for (const hgt of [15, 12.75]) { w.put(`A${r}`, '', { border: 'L' }); w.put(`H${r}`, '', { border: 'R' }); w.height(r, hgt); r++; }
  sig.forEach(([a, b, , text], i) => w.put(`${a}${r}:${b}${r}`, text, { border: `B${i === 0 ? 'L' : ''}${i === 3 ? 'R' : ''}`, valign: 'bottom', size: 10 }));
  w.fit(r, 90);
  return { r, page: [start, r] };
}

const two = (n) => String(Number(n) || 0).padStart(2, '0');

async function calendarSheet(wb, d) {
  const ws = newSheet(wb, 'Training Calendar', CAL_W, { margins: { left: 0.25, right: 0.25, top: 0.25, bottom: 0.25, header: 0, footer: 0 }, horizontalCentered: true, verticalCentered: true });
  const logos = { left: await loadLogo(wb, d.s.left_logo, OFFICIAL.sicip), right: await loadLogo(wb, d.s.right_logo, OFFICIAL.bacco) };
  const cal = calendarPages(wb, ws, d, logos);
  const syn = synopsisPage(ws, d, logos, cal.r);
  // One scale for every page so each printed page holds exactly one template page (A4 landscape).
  const pageH = Math.max(...[...cal.pages, syn.page].map(([a, b]) => { let h = 0; for (let x = a; x <= b; x++) h += ws.rowHeight(x); return h; }));
  const widthPt = CAL_W.reduce((t, x) => t + Math.floor(x * 7 + 5), 0) * 0.75;
  ws.pageSetup.scale = Math.floor(Math.min(100, (100 * 552) / pageH, (100 * 800) / widthPt));
  return ws;
}

// ----- TD-11 Lesson Plan (one sheet per class) -----
const LP_W = [8.73, 8.73, 8.73, 8.73, 8.73, 8.73, 8.73, 8.73, 9.18, 9.18, 9.73, 11.18, 8.73, 8.73];

function minutes(n) { return n ? `${n} min` : ''; }
function hoursText(day, steps) {
  if (day.hours) return `${day.hours} Hour${day.hours === 1 ? '' : 's'}`;
  const m = steps.reduce((t, x) => t + (x.min || 0), 0);
  if (!m) return '';
  const h = Math.floor(m / 60); const r = m % 60;
  return `${h ? `${h} Hour${h === 1 ? '' : 's'}` : ''}${h && r ? ' ' : ''}${r ? `${r} min` : ''}`;
}

async function lessonSheet(wb, d, day, logos, name) {
  const ws = newSheet(wb, name, LP_W, { margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 }, horizontalCentered: true, fitToPage: true, fitToWidth: 1, fitToHeight: 0, hidden: [9] });
  const w = writer(ws, LP_W);
  const steps = lessonSteps(day);
  w.height(1, 55.5);
  w.put('A1:N1', d.s.program_title, { bold: true, size: 22 });
  placeLogo(ws, logos.left, 0, 0, 409576, 31750, 140, 50);
  placeLogo(ws, logos.right, 11, 0, 266700, 31750, 151, 50);
  w.put('A2', 'TD-11', { bold: true, wrap: false });
  w.put('B2:N2', 'Lesson Plan', { bold: true, size: 20 });
  w.height(2, 35);
  const info = [['Course Name:', d.s.course_name], ['Module:', [day.module_id, day.module_name].filter(Boolean).join(': ')], ['Competence:', day.competence], ['Lesson:', day.title ? `Day-${day.day}: ${day.title}` : `Day-${day.day}`]];
  info.forEach(([label, value], i) => {
    const r = 3 + i;
    w.put(`A${r}:B${r}`, label, { bold: true, align: 'right', wrap: false });
    w.put(`C${r}:K${r}`, value, { size: 11, align: 'left' });
    w.fit(r, 20.15);
  });
  w.put('L3:L4', 'Duration:', { bold: true, align: 'right' });
  w.put('M3:N4', hoursText(day, steps), { bold: true, size: 13 });
  w.put('L5:L6', 'Date/Time:', { bold: true, align: 'right' });
  w.put('M5:N6', [fmt(day.date), day.time || d.s.batch_time].filter(Boolean).join('\n'), { bold: true, size: 10 });
  const obj = day.objectives.map((t, i) => `${i + 1}. ${t}`).join('\n');
  w.put('A7:N7', { richText: [{ text: 'Lesson Objectives: ', font: { name: TNR, bold: true, size: 12 } }, { text: obj ? `By the end of this lesson, trainees will be able to:\n${obj}` : '', font: { name: TNR, size: 11 } }] }, { align: 'left', valign: 'top', size: 11 });
  w.fit(7, 42);
  w.put('A8:N8', 'Lesson Development', { bold: true, size: 16 });
  w.height(8, 20);
  w.put('A9', 'S.L No', { bold: true });
  w.put('B9:H9', 'Key Teaching points', { bold: true });
  w.put('I9', 'Duration', { bold: true });
  w.put('J9', '', {});
  w.put('K9', 'Teaching Methods', { bold: true });
  w.put('L9:N9', 'Training Aids/ Materials', { bold: true });
  w.height(9, 47.25);
  const n = Math.max(14, steps.length);
  for (let i = 0; i < n; i++) {
    const r = 10 + i; const x = steps[i] || {};
    w.put(`A${r}`, i + 1, { size: 11 });
    w.put(`B${r}:H${r}`, x.text || '', { size: 11, align: 'left' });
    w.put(`I${r}`, minutes(x.min), { size: 11 });
    w.put(`J${r}`, '', { size: 11 });
    w.put(`K${r}`, x.method || '', { size: 10 });
    w.put(`L${r}:N${r}`, x.aids || '', { size: 10 });
    w.fit(r, 30);
  }
  return ws;
}

async function lessonPlanSheets(wb, d, onlyDay) {
  const logos = { left: await loadLogo(wb, d.s.left_logo, OFFICIAL.sicip), right: await loadLogo(wb, d.s.right_logo, OFFICIAL.bacco) };
  let days = d.days.filter((x) => (onlyDay ? x.day === onlyDay : x.has_module));
  if (!days.length) days = d.days.slice(0, 1);
  for (const day of days) await lessonSheet(wb, d, day, logos, `Day-${day.day}`);
}

/** kind: 'calendar' (TD-10 with synopsis) | 'lesson-plan' (TD-11, every class or one day). Returns an xlsx Buffer. */
async function workbook(courseId, kind, { day } = {}) {
  const d = await data(courseId);
  if (!d) return null;
  const wb = new Workbook();
  wb.creator = 'MahfuzAcademy';
  wb.created = new Date();
  if (kind === 'calendar') await calendarSheet(wb, d);
  else await lessonPlanSheets(wb, d, Number(day) || null);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { data, workbook, metaFromBody, splitTitle, sessionFlow, lessonSteps, META_FIELDS, DEFAULT_METHOD, DEFAULT_TOOLS };
