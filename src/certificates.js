'use strict';
/**
 * Certificates: issued once per learner per course (facts frozen in a snapshot at issue time), rendered to
 * an A4 landscape PDF on demand and verifiable by anyone at /verify/<uid>.
 *
 * Each course has its own certificate design (Admin → course → Certificate design). The templates follow
 * the AI Literacy Meter certificate style: cream page, double border in the accent colour,
 * "CERTIFICATE of PARTICIPATION" heading, the participant in a serif italic, a facts row (total hours,
 * start date, end date, duration), signature, "Organized by" name + logo, sponsor names + logos, and a QR code.
 */
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const QRCode = require('qrcode');
const util = require('./util');

const W = 841.89; // A4 landscape, points
const H = 595.28;
const UID_RE = /^MA-\d{4}-C\d{1,6}-\d{5,}$/;
const isUid = (s) => typeof s === 'string' && UID_RE.test(s);
const certBase = () => String(process.env.CERT_BASE_URL || process.env.APP_URL || 'https://mahfuzacademy.site').replace(/\/+$/, '');
const MAX_SPONSORS = 6;

const TEMPLATES = {
  classic: 'Classic: signature left, "Organized by" centre, sponsors right',
  logo_left: 'Logo left: "Organized by" left, signature centre, sponsors right',
  modern: 'Colourful: MahfuzAcademy ribbon, signature left, "Organized by" centre, sponsors right',
};
const DEFAULT_DESIGN = {
  template: 'classic',
  accent: '#0D5430',
  background: '#FEFBEF',
  heading: 'CERTIFICATE',
  connector: 'of',
  kind: 'PARTICIPATION',
  presented: 'THIS CERTIFICATE IS HEREWITH PRESENTED TO',
  body: 'has successfully completed',
  signer_name: '',
  signer_title: '',
  organizer_label: 'Organized by',
  sponsor_label: 'Sponsored by',
  footer_note: '',
  show_hours: true,
  show_dates: true,
  show_duration: true,
  show_organizer: true,
  show_sponsors: true,
};
const BOOL_KEYS = ['show_hours', 'show_dates', 'show_duration', 'show_organizer', 'show_sponsors'];
const TEXT_LIMITS = { heading: 30, connector: 12, kind: 30, presented: 80, body: 120, signer_name: 80, signer_title: 80, organizer_label: 30, sponsor_label: 30, footer_note: 160 };
const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

/** Any input (stored JSON string, form body, object) -> a complete, valid design. */
function normalizeDesign(input) {
  let d = input;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { d = {}; } }
  if (!d || typeof d !== 'object') d = {};
  const out = { ...DEFAULT_DESIGN };
  if (Object.prototype.hasOwnProperty.call(TEMPLATES, d.template)) out.template = d.template;
  if (isHex(d.accent)) out.accent = d.accent.toUpperCase();
  if (isHex(d.background)) out.background = d.background.toUpperCase();
  for (const [k, max] of Object.entries(TEXT_LIMITS)) {
    if (typeof d[k] === 'string') {
      const v = d[k].replace(/\s+/g, ' ').trim().slice(0, max);
      out[k] = v || (['heading', 'kind', 'presented', 'body', 'organizer_label', 'sponsor_label'].includes(k) ? DEFAULT_DESIGN[k] : v);
    }
  }
  for (const k of BOOL_KEYS) if (k in d) out[k] = d[k] === true || d[k] === 1 || d[k] === 'on' || d[k] === '1' || d[k] === 'true';
  return out;
}

/** From the admin form: unchecked checkboxes are absent, so they mean false. */
function designFromForm(body) {
  const b = { ...body };
  for (const k of BOOL_KEYS) b[k] = b[k] === 'on' || b[k] === '1' || b[k] === 'true';
  return normalizeDesign(b);
}

/** Calendar days from start to end inclusive, or 0. */
function daysBetween(start, end) {
  if (!util.isDate(start) || !util.isDate(end)) return 0;
  const d = Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000) + 1;
  return d > 0 ? d : 0;
}
/** "1 day", "12 days", "3 months (90 days)", "1.5 months (45 days)". */
function durationLabel(start, end) {
  const days = daysBetween(start, end);
  if (!days) return '';
  if (days < 31) return `${days} day${days === 1 ? '' : 's'}`;
  const months = Math.round((days / 30.44) * 2) / 2;
  return `${months} month${months === 1 ? '' : 's'} (${days} days)`;
}
function hoursLabel(h) {
  const n = Number(h);
  if (!Number.isFinite(n) || n <= 0) return '';
  const v = Math.round(n * 10) / 10;
  return `${v} hour${v === 1 ? '' : 's'}`;
}

/** The facts row on the certificate. */
function certFacts(s, design = DEFAULT_DESIGN) {
  const cells = [];
  if (design.show_hours && hoursLabel(s.hours)) cells.push({ label: 'TOTAL HOURS', value: hoursLabel(s.hours) });
  if (design.show_dates && s.start) cells.push({ label: 'START DATE', value: util.fmtDate(s.start) });
  if (design.show_dates && s.end) cells.push({ label: 'END DATE', value: util.fmtDate(s.end) });
  const dur = durationLabel(s.start, s.end) || s.duration || '';
  if (design.show_duration && dur) cells.push({ label: 'DURATION', value: dur });
  return cells;
}

async function setting(key, def) {
  const r = await require('./db').one('SELECT value FROM settings WHERE key = ?', key);
  return r && r.value ? r.value : def;
}

/** The course's facts as frozen into a certificate snapshot. */
async function courseFacts(course) {
  const { all } = require('./db');
  const sponsors = await all('SELECT name, logo_id FROM course_sponsors WHERE course_id = ? ORDER BY position, id', course.id);
  return {
    v: 2,
    course: course.title,
    mode: { online: 'Online', physical: 'In-person', hybrid: 'Blended (online + in-person)' }[course.delivery_mode] || 'Online',
    venue: course.delivery_mode !== 'online' ? course.venue || '' : '',
    start: course.start_date || '',
    end: course.end_date || '',
    dates: course.start_date ? util.fmtRange(course.start_date, course.end_date) : '',
    duration: durationLabel(course.start_date, course.end_date) || course.duration_text || '',
    hours: course.total_hours != null ? Number(course.total_hours) : null,
    organizer: { name: course.organizer_name || '', logo: course.organizer_logo_id || null },
    sponsors: sponsors.slice(0, MAX_SPONSORS).map((x) => ({ name: x.name, logo: x.logo_id || null })),
    instructor: course.instructor_name || 'MD Hasan Mahfuz',
    signer_title: await setting('cert_signer_title', 'Lead Trainer, MahfuzAcademy'),
  };
}

async function issueCertificate(courseId, userId, { refresh = false } = {}) {
  const { one, tx, logActivity } = require('./db');
  const course = await one('SELECT * FROM courses WHERE id = ?', courseId);
  const user = await one('SELECT id, name, email FROM users WHERE id = ?', userId);
  if (!course || !user) return { error: 'Not found.' };
  const snapshot = JSON.stringify({ name: user.name, ...(await courseFacts(course)), issued: util.today() });
  const year = util.today().slice(0, 4);
  const prefix = `MA-${year}-C${course.id}-`;
  const r = await tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(?)', 9182100 + course.id);
    const ex = await t.one('SELECT * FROM certificates WHERE course_id = ? AND user_id = ?', course.id, user.id);
    if (ex) {
      if (refresh || ex.status !== 'active') {
        await t.run("UPDATE certificates SET snapshot = ?, status = 'active' WHERE id = ?", snapshot, ex.id);
        return { cert: await t.one('SELECT * FROM certificates WHERE id = ?', ex.id), created: false };
      }
      return { cert: ex, created: false };
    }
    const last = await t.one('SELECT uid FROM certificates WHERE uid LIKE ? ORDER BY length(uid) DESC, uid DESC LIMIT 1', prefix + '%');
    const seq = last ? Number(last.uid.slice(prefix.length)) + 1 : 1;
    const uid = prefix + String(seq).padStart(5, '0');
    await t.run('INSERT INTO certificates (uid, course_id, user_id, snapshot) VALUES (?,?,?,?)', uid, course.id, user.id, snapshot);
    return { cert: await t.one('SELECT * FROM certificates WHERE uid = ?', uid), created: true };
  });
  if (r.created) {
    await logActivity({ actorType: 'system', action: 'certificate_issue', detail: `${r.cert.uid} → ${user.email}`, courseId: course.id });
    require('./notify').certificateIssued(user, course, r.cert).catch(() => {});
  }
  return { ...r, course, user };
}

// ------------------------------------------------------------------------------------------ rendering
const hexRgb = (h) => { const n = parseInt(String(h).slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const INK = rgb(0.12, 0.11, 0.1);
const MUTED = rgb(0.35, 0.33, 0.3);
function latin1(text) {
  return String(text ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '').replace(/\s+/g, ' ').trim();
}
const looksLikePng = (b) => b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
/** Near-white PNG backgrounds become transparent so logos sit cleanly on the cream page. */
function stripNearWhite(bytes, threshold = 235) {
  if (!looksLikePng(bytes)) return bytes;
  try {
    const { PNG } = require('pngjs');
    const png = PNG.sync.read(bytes);
    const d = png.data;
    for (let i = 0; i < png.width * png.height; i++) {
      const o = i * 4;
      if (d[o] >= threshold && d[o + 1] >= threshold && d[o + 2] >= threshold) d[o + 3] = 0;
    }
    return PNG.sync.write(png);
  } catch {
    return bytes;
  }
}
async function embedImage(doc, bytes, strip = false) {
  if (!bytes) return null;
  try {
    const b = strip ? stripNearWhite(bytes) : bytes;
    if (looksLikePng(b)) return await doc.embedPng(b);
    if (b[0] === 0xff && b[1] === 0xd8) return await doc.embedJpg(b);
  } catch { /* fall back to text */ }
  return null;
}
function fitSize(font, text, size, maxWidth, min = 7) {
  let s = size;
  while (s > min && font.widthOfTextAtSize(text, s) > maxWidth) s -= 0.5;
  return s;
}
function wrap(font, text, size, maxWidth) {
  const lines = [];
  let cur = '';
  for (const w of text.split(' ').filter(Boolean)) {
    const c = cur ? `${cur} ${w}` : w;
    if (cur && font.widthOfTextAtSize(c, size) > maxWidth) { lines.push(cur); cur = w; } else cur = c;
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Pure renderer. s = snapshot facts (+ name), d = normalised design,
 * images = { organizer: Buffer|null, sponsors: [Buffer|null], signature: Buffer|null }.
 */
async function renderCertificate(s, d, images = {}, { uid = 'MA-0000-C0-00000', verifyUrl = '', revoked = false } = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle(`Certificate ${uid} - ${latin1(s.name)}`);
  doc.setAuthor(latin1(s.organizer && s.organizer.name) || 'MahfuzAcademy');
  doc.setSubject(latin1(s.course));
  doc.setCreator('MahfuzAcademy');
  const page = doc.addPage([W, H]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const nameFont = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);
  const ACC = hexRgb(d.accent);
  const maxW = W - 180;
  const centerText = (text, font, size, y, color = INK, cx = W / 2) => {
    const t = latin1(text);
    page.drawText(t, { x: cx - font.widthOfTextAtSize(t, size) / 2, y, size, font, color });
  };

  // page, borders
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: hexRgb(d.background) });
  if (d.template === 'modern') {
    const bands = ['#0E7C86', '#1BA3AE', '#7C3AED', '#FF4FA3', '#E8732A', '#C8F03C'];
    bands.forEach((c, i) => page.drawRectangle({ x: (W / bands.length) * i, y: H - 14, width: W / bands.length + 1, height: 14, color: hexRgb(c) }));
    bands.slice().reverse().forEach((c, i) => page.drawRectangle({ x: (W / bands.length) * i, y: 0, width: W / bands.length + 1, height: 8, color: hexRgb(c) }));
    page.drawRectangle({ x: 26, y: 24, width: W - 52, height: H - 62, borderColor: ACC, borderWidth: 1.4 });
    page.drawCircle({ x: 70, y: H - 90, size: 120, color: hexRgb('#FF4FA3'), opacity: 0.06 });
    page.drawCircle({ x: W - 60, y: 70, size: 140, color: hexRgb('#0E7C86'), opacity: 0.06 });
  } else {
    page.drawRectangle({ x: 28, y: 28, width: W - 56, height: H - 56, borderColor: ACC, borderWidth: 1.5 });
    page.drawRectangle({ x: 18, y: 18, width: W - 36, height: H - 36, borderColor: ACC, borderWidth: 5 });
  }

  // heading: CERTIFICATE of PARTICIPATION
  let y = H - 100;
  const segs = [
    { t: latin1(d.heading), f: bold, size: 32, c: INK },
    { t: latin1(d.connector), f: italic, size: 24, c: ACC },
    { t: latin1(d.kind), f: bold, size: 32, c: INK },
  ].filter((x) => x.t);
  let total = segs.reduce((a, x) => a + x.f.widthOfTextAtSize(x.t, x.size), 0) + 10 * (segs.length - 1);
  if (total > maxW) { const k = maxW / total; segs.forEach((x) => { x.size *= k; }); total = maxW; }
  let x = W / 2 - total / 2;
  for (const sg of segs) { page.drawText(sg.t, { x, y, size: sg.size, font: sg.f, color: sg.c }); x += sg.f.widthOfTextAtSize(sg.t, sg.size) + 10; }
  y -= 28;
  page.drawLine({ start: { x: W / 2 - 90, y }, end: { x: W / 2 - 20, y }, thickness: 1, color: ACC });
  page.drawLine({ start: { x: W / 2 + 20, y }, end: { x: W / 2 + 90, y }, thickness: 1, color: ACC });
  page.drawEllipse({ x: W / 2, y, xScale: 4, yScale: 4, color: ACC });

  y -= 32;
  centerText(d.presented, regular, fitSize(regular, latin1(d.presented), 11, maxW), y, MUTED);
  y -= 46;
  const name = latin1(s.name);
  centerText(name, nameFont, fitSize(nameFont, name, 30, maxW, 14), y, INK);

  // "has successfully completed "<course>" organized by <org>, held in-person at <venue>."
  const runs = [{ t: d.body, f: regular }, { t: `"${latin1(s.course)}"`, f: bold }];
  const org = s.organizer && s.organizer.name;
  if (org && d.show_organizer) runs.push({ t: 'organized by', f: regular }, { t: latin1(org), f: bold });
  if (s.venue) runs.push({ t: `held ${s.mode === 'Online' ? 'online' : 'at'}`, f: regular }, { t: latin1(s.venue), f: regular });
  else if (s.mode) runs.push({ t: `(${s.mode.toLowerCase()})`, f: regular });
  const tokens = [];
  runs.forEach((r) => latin1(r.t).split(' ').filter(Boolean).forEach((w) => tokens.push({ w, f: r.f })));
  if (tokens.length) tokens[tokens.length - 1].w += '.';
  let size = 13.5;
  const layout = (sz) => {
    const sw = regular.widthOfTextAtSize(' ', sz);
    const lines = [];
    let cur = [];
    let w = 0;
    for (const t of tokens) {
      const ww = t.f.widthOfTextAtSize(t.w, sz);
      if (cur.length && w + sw + ww > maxW) { lines.push(cur); cur = [t]; w = ww; } else { w += (cur.length ? sw : 0) + ww; cur.push(t); }
    }
    if (cur.length) lines.push(cur);
    return lines;
  };
  let lines = layout(size);
  while (lines.length > 3 && size > 9) lines = layout((size -= 0.5));
  y -= 34;
  const sw = regular.widthOfTextAtSize(' ', size);
  lines.forEach((ln, i) => {
    const lw = ln.reduce((a, t, k) => a + t.f.widthOfTextAtSize(t.w, size) + (k ? sw : 0), 0);
    let lx = W / 2 - lw / 2;
    ln.forEach((t, k) => { if (k) lx += sw; page.drawText(t.w, { x: lx, y: y - i * size * 1.35, size, font: t.f, color: INK }); lx += t.f.widthOfTextAtSize(t.w, size); });
  });

  // facts row: TOTAL HOURS | START DATE | END DATE | DURATION
  const cells = certFacts(s, d);
  if (cells.length) {
    const paraEnd = y - (lines.length - 1) * size * 1.35;
    const rowTop = Math.min(292, paraEnd - 30);
    const rowW = Math.min(maxW, 150 * cells.length);
    const left = W / 2 - rowW / 2;
    const cw = rowW / cells.length;
    page.drawLine({ start: { x: left, y: rowTop }, end: { x: left + rowW, y: rowTop }, thickness: 0.8, color: ACC });
    page.drawLine({ start: { x: left, y: rowTop - 46 }, end: { x: left + rowW, y: rowTop - 46 }, thickness: 0.8, color: ACC });
    cells.forEach((c, i) => {
      const cx = left + cw * i + cw / 2;
      if (i) page.drawLine({ start: { x: left + cw * i, y: rowTop - 8 }, end: { x: left + cw * i, y: rowTop - 38 }, thickness: 0.5, color: ACC, opacity: 0.6 });
      centerText(c.label, bold, 8, rowTop - 16, ACC, cx);
      const v = latin1(c.value);
      centerText(v, italic, fitSize(italic, v, 13, cw - 12, 8), rowTop - 35, INK, cx);
    });
  }

  // footer zones
  const LINE_Y = 116;
  const sigX = d.template === 'logo_left' ? W / 2 : 160;
  const orgX = d.template === 'logo_left' ? 160 : W / 2;
  const spX = W - 165;
  const drawImg = (img, cx, top, maxw, maxh) => {
    const k = Math.min(maxw / img.width, maxh / img.height);
    const w = img.width * k;
    const h = img.height * k;
    page.drawImage(img, { x: cx - w / 2, y: top - h, width: w, height: h });
    return h;
  };

  // signature
  const sig = await embedImage(doc, images.signature, true);
  if (sig) drawImg(sig, sigX, LINE_Y + 56, 150, 50);
  page.drawLine({ start: { x: sigX - 80, y: LINE_Y }, end: { x: sigX + 80, y: LINE_Y }, thickness: 1, color: ACC });
  const signer = latin1(d.signer_name || s.instructor);
  const signerTitle = latin1(d.signer_title || s.signer_title || 'Chief Trainer');
  if (!sig && signer) centerText(signer, nameFont, fitSize(nameFont, signer, 20, 170, 10), LINE_Y + 8, hexRgb('#1D5FAF'), sigX);
  centerText(signer, bold, fitSize(bold, signer, 11, 200), LINE_Y - 15, INK, sigX);
  centerText(signerTitle, regular, fitSize(regular, signerTitle, 9, 200, 6), LINE_Y - 28, MUTED, sigX);

  // organizer: label, logo, name
  const LABEL_Y = LINE_Y + 8;
  if (d.show_organizer) {
    const orgName = latin1(org) || 'MahfuzAcademy';
    centerText(org ? d.organizer_label : 'Issued by', bold, 10, LABEL_Y, MUTED, orgX);
    const logo = org ? await embedImage(doc, images.organizer, true) : null;
    if (logo) {
      const h = drawImg(logo, orgX, LINE_Y - 2, 140, 36);
      centerText(orgName, regular, fitSize(regular, orgName, 8.5, 200, 6), LINE_Y - h - 12, INK, orgX);
    } else {
      const lns = wrap(bold, orgName, 12, 200).slice(0, 2);
      lns.forEach((l, i) => centerText(l, bold, 12, LINE_Y - 12 - i * 14, INK, orgX));
    }
  }

  // sponsors: names + logos, up to 6 (two rows when more than 3)
  const sponsors = d.show_sponsors ? (s.sponsors || []).slice(0, MAX_SPONSORS) : [];
  if (sponsors.length) {
    centerText(d.sponsor_label, bold, 10, LABEL_Y, MUTED, spX);
    const zoneW = 240;
    const rows = sponsors.length > 3 ? 2 : 1;
    const perRow = Math.ceil(sponsors.length / rows);
    const rowH = rows === 1 ? 50 : 34;
    for (let i = 0; i < sponsors.length; i++) {
      const r = Math.floor(i / perRow);
      const inRow = Math.min(perRow, sponsors.length - r * perRow);
      const cw = zoneW / inRow;
      const cx = spX - zoneW / 2 + cw * (i - r * perRow) + cw / 2;
      const top = LINE_Y - 2 - r * rowH;
      const sp = sponsors[i];
      const spName = latin1(sp.name);
      const img = await embedImage(doc, images.sponsors && images.sponsors[i], true);
      if (img) {
        const h = drawImg(img, cx, top, cw - 10, rowH - 14);
        centerText(spName, regular, fitSize(regular, spName, rows === 1 ? 7.5 : 6.5, cw - 6, 5), top - h - 8, INK, cx);
      } else {
        const fs = rows === 1 ? 10 : 8;
        const lns = wrap(bold, spName, fs, cw - 8).slice(0, 2);
        lns.forEach((l, k) => centerText(l, bold, fitSize(bold, l, fs, cw - 6, 5), top - 12 - k * (fs + 2), INK, cx));
      }
    }
  }

  // ID, note, QR
  page.drawText(`Certificate ID: ${uid}`, { x: 42, y: 38, size: 8, font: regular, color: MUTED });
  const issued = s.issued ? `Issued ${util.fmtDate(s.issued)} via MahfuzAcademy` : 'Issued via MahfuzAcademy';
  centerText([latin1(d.footer_note), issued].filter(Boolean).join('  |  '), regular, 7.5, 38, MUTED);
  if (verifyUrl) {
    const qr = await doc.embedPng(await QRCode.toBuffer(verifyUrl, { type: 'png', margin: 1, width: 320, errorCorrectionLevel: 'M' }));
    const q = 62;
    page.drawImage(qr, { x: W - 42 - q, y: H - 42 - q, width: q, height: q });
    centerText('Scan to verify', regular, 6.5, H - 42 - q - 9, MUTED, W - 42 - q / 2);
  }
  if (revoked) page.drawText('REVOKED', { x: W / 2 - 190, y: H / 2 - 40, size: 100, font: bold, color: rgb(0.88, 0.11, 0.28), opacity: 0.25 });
  return Buffer.from(await doc.save());
}

/** Loads the images a snapshot refers to. */
async function loadImages(s, course) {
  const { readFile } = require('./storage');
  return {
    organizer: s.organizer && s.organizer.logo ? await readFile(s.organizer.logo) : null,
    sponsors: await Promise.all((s.sponsors || []).slice(0, MAX_SPONSORS).map((x) => (x.logo ? readFile(x.logo) : null))),
    signature: course && course.cert_signature_id ? await readFile(course.cert_signature_id) : null,
  };
}

/** Facts for a snapshot; certificates issued before v2 take the newer facts from the course. */
async function snapshotFacts(cert, course) {
  const s = JSON.parse(cert.snapshot);
  if (s.v >= 2 || !course) return s;
  return { ...(await courseFacts(course)), ...s, v: 2 };
}

async function certificatePdf(cert) {
  const course = await require('./db').one('SELECT * FROM courses WHERE id = ?', cert.course_id);
  const s = await snapshotFacts(cert, course);
  const design = normalizeDesign(course && course.cert_design);
  return renderCertificate(s, design, await loadImages(s, course), { uid: cert.uid, verifyUrl: `${certBase()}/verify/${cert.uid}`, revoked: cert.status !== 'active' });
}

/** A sample certificate for the design page. */
async function previewPdf(course, designOverride) {
  const s = { name: 'Sample Participant', ...(await courseFacts(course)), issued: util.today() };
  const design = normalizeDesign(designOverride || course.cert_design);
  return renderCertificate(s, design, await loadImages(s, course), { uid: `MA-${util.today().slice(0, 4)}-C${course.id}-00000`, verifyUrl: `${certBase()}/verify` });
}

module.exports = {
  isUid, certBase, issueCertificate, certificatePdf, previewPdf, renderCertificate, courseFacts,
  TEMPLATES, DEFAULT_DESIGN, MAX_SPONSORS, normalizeDesign, designFromForm, durationLabel, hoursLabel, daysBetween, certFacts,
};
