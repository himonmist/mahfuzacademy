'use strict';
/**
 * Course reports in the SICIP-BACCO format, as Excel workbooks:
 *   1. Training Calendar (TD-10): header block, then Day 1..N in pages of 12 / 16 / 16 rows with Key Notes.
 *   2. Synopsis of Training Calendar: class counts, key dates, holidays and the signature blocks.
 * Rows are filled from the course itself (class titles, dates, venue, lesson headings) and from the
 * report settings saved on the course (batch details, per-day overrides), so the report stays current.
 */
const ExcelJS = require('exceljs');
const { one, all } = require('./db');
const storage = require('./storage');
const util = require('./util');

const DEFAULT_METHOD = 'Lecture, demonstration, hands-on practice';
const DEFAULT_TOOLS = 'Multimedia, laptop, internet, AI tools';
const META_FIELDS = ['program_title', 'course_name', 'td_code', 'batch_code', 'ti_name', 'batch_id', 'batch_creation_date', 'batch_enrollment_date',
  'lead_trainer', 'associate_trainer', 'location', 'batch_time', 'concept_classes', 'practical_classes', 'lab_classes', 'mock_sessions', 'fa_count',
  'fa1_date', 'fa2_date', 'fa3_date', 'final_date', 'tms_enrollment_date', 'fa1_report_date', 'fa2_report_date', 'fa3_report_date',
  'quarter', 'holidays', 'key_notes', 'default_method', 'default_tools', 'left_logo', 'right_logo', 'days_total'];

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
    all("SELECT module_id, title, body, kind FROM items WHERE course_id = ? AND published = 1 ORDER BY position, id", courseId),
    all("SELECT 'sponsor' AS src, name, logo_id FROM course_sponsors WHERE course_id = ? AND logo_id IS NOT NULL ORDER BY position, id", courseId),
  ]);
  if (c.organizer_logo_id) brands.unshift({ src: 'organizer', name: c.organizer_name || 'Organizer', logo_id: c.organizer_logo_id });
  const byModule = new Map();
  for (const it of items) { if (!byModule.has(it.module_id)) byModule.set(it.module_id, []); byModule.get(it.module_id).push(it); }

  const pick = (re) => (brands.find((b) => re.test(b.name || '')) || {}).logo_id;
  const s = {
    program_title: names.program || 'SICIP-BACCO Program (Phase-1)',
    course_name: names.course ? `${names.course.replace(/\s+course$/i, '')} Course` : c.title,
    td_code: 'TD-10', batch_code: '', ti_name: c.organizer_name || '', batch_id: '', batch_creation_date: '', batch_enrollment_date: '',
    lead_trainer: c.instructor_name || 'MD Hasan Mahfuz', associate_trainer: '', location: c.venue || '', batch_time: c.schedule_text || '',
    concept_classes: '', practical_classes: '', lab_classes: '', mock_sessions: '', fa_count: '',
    fa1_date: '', fa2_date: '', fa3_date: '', final_date: '', tms_enrollment_date: '', fa1_report_date: '', fa2_report_date: '', fa3_report_date: '',
    quarter: '', holidays: '', key_notes: '', default_method: DEFAULT_METHOD, default_tools: DEFAULT_TOOLS,
    left_logo: pick(/sicip/i) || c.organizer_logo_id || (brands[0] || {}).logo_id || '',
    right_logo: pick(/bacco/i) || (brands.find((b) => b.src === 'sponsor') || {}).logo_id || '',
    days_total: '',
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
    });
  }
  const dated = days.filter((d) => d.date).map((d) => d.date).sort();
  const holidays = String(s.holidays || '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[0]).map(([name, n]) => ({ name, days: n || '' }));
  return { course: c, s, days, holidays, start: dated[0] || '', end: dated[dated.length - 1] || '', brands };
}

/** Saves report settings from the form body (top-level fields and per-day overrides). */
function metaFromBody(b, current) {
  const meta = parseMeta(current);
  for (const k of META_FIELDS) meta[k] = util.str(b[k], k === 'holidays' || k === 'key_notes' ? 2000 : 200);
  const days = {};
  for (const [key, v] of Object.entries(b)) {
    const m = /^d(\d{1,3})_(module_id|module_name|date|outcomes|location|method|tools)$/.exec(key);
    if (!m || !util.str(v)) continue;
    (days[m[1]] = days[m[1]] || {})[m[2]] = util.str(v, 500);
  }
  meta.days = days;
  return JSON.stringify(meta);
}

// ---------- Excel ----------
const THIN = { style: 'thin', color: { argb: 'FF000000' } };
const BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };
const FONT = 'Roboto';
const fmt = (d) => (d ? util.fmtDate(d) : '');
const two = (n) => (n === '' || n === null || n === undefined ? '00' : String(n).padStart(2, '0'));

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

async function loadLogo(wb, id) {
  if (!id) return null;
  const buf = await storage.readFile(Number(id));
  if (!buf || !storage.isPngOrJpeg(buf)) return null;
  return { id: wb.addImage({ buffer: buf, extension: buf[0] === 0x89 ? 'png' : 'jpeg' }), ...imageSize(buf) };
}

/** Puts a logo inside a box (col/row in 0-based Excel units), scaled to fit. */
function placeLogo(ws, logo, col, row, maxW, maxH) {
  if (!logo) return;
  const k = Math.min(maxW / logo.w, maxH / logo.h);
  ws.addImage(logo.id, { tl: { col, row }, ext: { width: Math.round(logo.w * k), height: Math.round(logo.h * k) }, editAs: 'oneCell' });
}

function sheet(wb, name) {
  const ws = wb.addWorksheet(name, {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
    views: [{ showGridLines: false }],
  });
  ws.columns = [14, 16, 10, 22, 26, 22, 18, 15].map((width) => ({ width }));
  ws.properties.defaultRowHeight = 20;
  return ws;
}

/** Writes value into a merged range with font/alignment and (optionally) a box border on every cell. */
function put(ws, range, value, { bold = false, size = 11, align = 'center', border = true, italic = false, underline = false, wrap = true, valign = 'middle' } = {}) {
  ws.mergeCells(range);
  const [a] = range.split(':');
  const cell = ws.getCell(a);
  cell.value = value;
  cell.font = { name: FONT, size, bold, italic, underline };
  cell.alignment = { horizontal: align, vertical: valign, wrapText: wrap };
  if (border) {
    const [s, e] = range.split(':');
    const sc = ws.getCell(s); const ec = ws.getCell(e || s);
    for (let r = sc.row; r <= ec.row; r++) for (let col = sc.col; col <= ec.col; col++) ws.getCell(r, col).border = BOX;
  }
  return cell;
}

function pageHeader(ws, r, d, logos, page, first) {
  ws.getRow(r).height = 50;
  if (first) {
    put(ws, `A${r}:B${r}`, '', { border: true });
    put(ws, `C${r}:F${r}`, d.s.program_title, { bold: true, size: 20 });
    put(ws, `G${r}:H${r}`, '', { border: true });
  } else {
    put(ws, `C${r}:F${r}`, d.s.program_title, { bold: true, italic: true, size: 18 });
  }
  placeLogo(ws, logos.left, 0.15, r - 1 + 0.08, 175, 58);
  placeLogo(ws, logos.right, 6.2, r - 1 + 0.08, 190, 58);
  const t = r + 1;
  if (first) {
    put(ws, `A${t}`, d.s.td_code, { bold: true });
    put(ws, `B${t}:G${t}`, `Training Calendar for ${d.s.course_name}`, { bold: true, size: 12 });
  } else {
    put(ws, `A${t}:G${t}`, `Training Calendar for ${d.s.course_name}`, { bold: true, size: 12 });
  }
  put(ws, `H${t}`, `Page-${page}`, { bold: true, size: 12 });
  return t + 1;
}

function tableHead(ws, r) {
  put(ws, `A${r}:H${r}`, 'Competency As Per Competency Standard (CS)', { bold: true });
  r++;
  ws.getRow(r).height = 32;
  ['Module-ID', 'Module Name', 'Training Days', 'Training Date', 'Elements/Learning Outcomes', 'Training Location', 'Teaching Method', 'Teaching tools(aid)']
    .forEach((h, i) => put(ws, `${'ABCDEFGH'[i]}${r}`, h, { bold: true }));
  return r + 1;
}

function dayRows(ws, r, days) {
  for (const d of days) {
    const lines = Math.max(1, Math.ceil(String(d.outcomes).length / 30), Math.ceil(String(d.module_name).length / 18), Math.ceil(String(d.method).length / 20));
    ws.getRow(r).height = Math.max(26, Math.min(90, lines * 14));
    const vals = [d.module_id, d.module_name, `Day-${d.day}`, fmt(d.date), d.outcomes, d.location, d.method, d.tools];
    vals.forEach((v, i) => put(ws, `${'ABCDEFGH'[i]}${r}`, v, { bold: i === 2, size: i === 2 ? 11 : 10, align: i === 4 || i === 1 ? 'left' : 'center' }));
    r++;
  }
  return r;
}

function keyNotes(ws, r, text, label) {
  ws.getRow(r).height = 54;
  put(ws, `A${r}:H${r}`, { richText: [{ text: `${label}\n`, font: { name: FONT, bold: true, underline: true, size: 11 } }, { text: text || '', font: { name: FONT, size: 10 } }] }, { align: 'left', valign: 'top' });
  return r + 1;
}

async function calendarSheet(wb, d) {
  const ws = sheet(wb, 'Training Calendar');
  const logos = { left: await loadLogo(wb, d.s.left_logo), right: await loadLogo(wb, d.s.right_logo) };
  let r = pageHeader(ws, 1, d, logos, 1, true);
  ws.getRow(r).height = 8; r++;
  const left = [['TI Name:', d.s.ti_name], ['Batch ID :', d.s.batch_id], ['Batch Creation Date:', fmt(d.s.batch_creation_date)], ['Batch Enrollment Date:', fmt(d.s.batch_enrollment_date)], ['Lead Trainer:', d.s.lead_trainer]];
  const right = [['Location:', d.s.location], ['Batch Time:', d.s.batch_time], ['Batch Start Date:', fmt(d.start)], ['Batch End Date:', fmt(d.end)], ['Associate Trainer:', d.s.associate_trainer]];
  for (let i = 0; i < 5; i++) {
    put(ws, `A${r}:C${r}`, left[i][0], { bold: true, align: 'right' });
    put(ws, `D${r}:E${r}`, left[i][1], { align: 'left' });
    put(ws, `F${r}:G${r}`, right[i][0], { bold: true, align: 'right' });
    put(ws, `H${r}`, right[i][1], { size: 10 });
    r++;
  }
  ws.getRow(r).height = 8; r++;
  const chunks = [d.days.slice(0, 12)];
  for (let i = 12; i < d.days.length; i += 16) chunks.push(d.days.slice(i, i + 16));
  chunks.forEach((rows, idx) => {
    if (idx > 0) {
      ws.getRow(r - 1).addPageBreak();
      r = pageHeader(ws, r, d, logos, idx + 1, false);
    }
    r = tableHead(ws, r);
    r = dayRows(ws, r, rows);
    r = keyNotes(ws, r, idx === chunks.length - 1 ? d.s.key_notes : '', idx === 0 ? 'Key Notes:' : 'Key Note:');
    r++;
  });
  return ws;
}

async function synopsisSheet(wb, d) {
  const ws = sheet(wb, 'Synopsis');
  const logos = { left: await loadLogo(wb, d.s.left_logo), right: await loadLogo(wb, d.s.right_logo) };
  ws.getRow(1).height = 52;
  put(ws, 'C1:F1', d.s.program_title, { bold: true, italic: true, size: 18 });
  placeLogo(ws, logos.left, 0.15, 0.08, 175, 60);
  placeLogo(ws, logos.right, 6.2, 0.08, 190, 60);
  ws.getRow(2).height = 8;
  put(ws, 'A3:H3', `Synopsys of Training Calendar for Batch of ${d.s.course_name}${d.s.batch_code ? ` (${d.s.batch_code})` : ''}`, { bold: true, size: 12 });
  ws.getRow(4).height = 8;
  ws.getRow(5).height = 28;
  const total = d.days.length;
  put(ws, 'B5:H5', { richText: [
    { text: `Total Class: ${two(total)}`, font: { name: FONT, bold: true, size: 11 } },
    { text: `      Concept Class: ${two(d.s.concept_classes)}      Practical Class: ${two(d.s.practical_classes)}      Computer Lab: ${two(d.s.lab_classes)}      Mock Session: ${two(d.s.mock_sessions)}      Formative Assessment: ${two(d.s.fa_count)}`, font: { name: FONT, size: 11 } },
  ] }, { align: 'left' });
  ws.getRow(6).height = 8;
  const left = [['Class Start (Orientation) Date:', fmt(d.start)], ['Formative Assessment (FA)-1  Date:', fmt(d.s.fa1_date)], ['Formative Assessment (FA)-2  Date:', fmt(d.s.fa2_date)], ['Formative Assessment (FA)-3  Date:', fmt(d.s.fa3_date)], ['Class End Date:', fmt(d.end)]];
  const right = [['TMS Enrollment Date:', fmt(d.s.tms_enrollment_date)], ['FA-1 Report Sending Date to PIU:', fmt(d.s.fa1_report_date)], ['FA-2 Report Sending Date to PIU:', fmt(d.s.fa2_report_date)], ['FA-3 Report Sending Date to PIU:', fmt(d.s.fa3_report_date)], ['Final (Summative) Assessment Date:', fmt(d.s.final_date)]];
  let r = 7;
  for (let i = 0; i < 5; i++) {
    ws.getRow(r).height = 24;
    put(ws, `A${r}:C${r}`, left[i][0], { bold: true, align: 'right' });
    put(ws, `D${r}`, left[i][1]);
    put(ws, `F${r}:G${r}`, right[i][0], { bold: true, align: 'right' });
    put(ws, `H${r}`, right[i][1], { size: 10 });
    r++;
  }
  ws.getRow(r).height = 8; r++;
  const hol = d.holidays.length ? d.holidays : [{ name: '', days: '' }, { name: '', days: '' }];
  const hStart = r;
  put(ws, `E${r}:F${r}`, 'Name of Holiday');
  put(ws, `G${r}:H${r}`, 'No of days');
  r++;
  for (const h of hol) { put(ws, `E${r}:F${r}`, h.name, { size: 10 }); put(ws, `G${r}:H${r}`, h.days, { size: 10 }); r++; }
  put(ws, `B${hStart}:D${r - 1}`, `Holidays in Quarter-${d.s.quarter || ''}`);
  ws.getRow(r).height = 8; r++;
  // Prepared by
  put(ws, `A${r}:H${r}`, 'Prepared By', { bold: true, underline: true, border: false });
  const pTop = r;
  r++;
  ws.getRow(r).height = 30; r++;
  const prep = [[d.s.lead_trainer || 'Lead Trainer Name', d.s.associate_trainer || 'Associate Trainer Name'], ['Lead Trainer', 'Associate Trainer'], [d.s.ti_name || 'TI Name', d.s.ti_name || 'TI Name']];
  for (const [a, b] of prep) {
    put(ws, `A${r}:D${r}`, a, { bold: true, border: false });
    put(ws, `E${r}:H${r}`, b, { bold: true, border: false });
    r++;
  }
  outline(ws, pTop, r - 1);
  ws.getRow(r).height = 8; r++;
  // Checked / Reviewed / Forwarded / Approved
  const sTop = r;
  const sig = [['A', 'B', 'Checked By', ['', 'Center-In-Charge', d.s.ti_name || 'TI Name']],
    ['C', 'D', 'Reviewed By', ['Asst. Coordinator', '(Training Assessment & Monitoring)', 'SICIP-BACCO Program PIU']],
    ['E', 'F', 'Forwarded By', ['Coordinator', '(Training Assessment & Monitoring)', 'SICIP-BACCO Program PIU']],
    ['G', 'H', 'Approved By', ['', 'Chief Coordinator', 'SICIP-BACCO Program PIU']]];
  for (const [a, b, label] of sig) put(ws, `${a}${r}:${b}${r}`, label, { underline: true, border: false });
  r++;
  for (let k = 0; k < 3; k++) { ws.getRow(r).height = 22; r++; }
  for (let line = 0; line < 3; line++) {
    for (const [a, b, , lines] of sig) put(ws, `${a}${r}:${b}${r}`, lines[line], { border: false, size: 10 });
    r++;
  }
  outline(ws, sTop, r - 1);
  return ws;
}

/** Outer border around rows top..bottom, columns A..H (keeps inner cells borderless). */
function outline(ws, top, bottom) {
  for (let r = top; r <= bottom; r++) {
    for (let c = 1; c <= 8; c++) {
      const cell = ws.getCell(r, c);
      cell.border = { ...(cell.border || {}), ...(r === top ? { top: THIN } : {}), ...(r === bottom ? { bottom: THIN } : {}), ...(c === 1 ? { left: THIN } : {}), ...(c === 8 ? { right: THIN } : {}) };
    }
  }
}

/** kind: 'calendar' | 'synopsis' | 'both'. Returns an xlsx Buffer. */
async function workbook(courseId, kind) {
  const d = await data(courseId);
  if (!d) return null;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MahfuzAcademy';
  wb.created = new Date();
  if (kind === 'calendar' || kind === 'both') await calendarSheet(wb, d);
  if (kind === 'synopsis' || kind === 'both') await synopsisSheet(wb, d);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { data, workbook, metaFromBody, splitTitle, META_FIELDS, DEFAULT_METHOD, DEFAULT_TOOLS };
