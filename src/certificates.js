'use strict';
/**
 * Certificates: issued once per learner per course (snapshot frozen at issue time), rendered to an A4 PDF
 * with a QR code on demand, verifiable by anyone at /verify/<uid>.
 */
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const QRCode = require('qrcode');
const util = require('./util');

const W = 841.89;
const H = 595.28;
const hex = (h) => { const n = parseInt(h.slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const latin1 = (t) => String(t ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '').replace(/\s+/g, ' ').trim();
const certBase = () => String(process.env.CERT_BASE_URL || process.env.APP_URL || 'https://mahfuzacademy.site').replace(/\/+$/, '');
const UID_RE = /^MA-\d{4}-C\d{1,6}-\d{5,}$/;
const isUid = (s) => typeof s === 'string' && UID_RE.test(s);

async function setting(key, def) {
  const r = await require('./db').one('SELECT value FROM settings WHERE key = ?', key);
  return r && r.value ? r.value : def;
}

async function issueCertificate(courseId, userId, { refresh = false } = {}) {
  const { one, tx, logActivity } = require('./db');
  const course = await one('SELECT * FROM courses WHERE id = ?', courseId);
  const user = await one('SELECT id, name, email FROM users WHERE id = ?', userId);
  if (!course || !user) return { error: 'Not found.' };
  const snapshot = JSON.stringify({
    name: user.name,
    course: course.title,
    mode: { online: 'Online', physical: 'In-person', hybrid: 'Blended (online + in-person)' }[course.delivery_mode] || 'Online',
    dates: course.start_date ? util.fmtRange(course.start_date, course.end_date) : '',
    duration: course.duration_text || '',
    instructor: course.instructor_name || 'MD Hasan Mahfuz',
    signer_title: await setting('cert_signer_title', 'Lead Trainer, MahfuzAcademy'),
    issued: util.today(),
  });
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

async function certificatePdf(cert) {
  const s = JSON.parse(cert.snapshot);
  const doc = await PDFDocument.create();
  doc.setTitle(`Certificate ${cert.uid}`);
  doc.setAuthor('MahfuzAcademy');
  const page = doc.addPage([W, H]);
  const serif = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);
  const serifR = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const sansB = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: hex('#FFF9F2') });
  // colourful ribbon (teal -> violet -> pink -> orange -> lime)
  const bands = ['#0E7C86', '#1BA3AE', '#7C3AED', '#FF4FA3', '#E8732A', '#C8F03C'];
  bands.forEach((c, i) => page.drawRectangle({ x: (W / bands.length) * i, y: H - 18, width: W / bands.length + 1, height: 18, color: hex(c) }));
  bands.slice().reverse().forEach((c, i) => page.drawRectangle({ x: (W / bands.length) * i, y: 0, width: W / bands.length + 1, height: 10, color: hex(c) }));
  page.drawRectangle({ x: 26, y: 30, width: W - 52, height: H - 70, borderColor: hex('#0E7C86'), borderWidth: 1.4 });
  page.drawCircle({ x: 70, y: H - 90, size: 120, color: hex('#FF4FA3'), opacity: 0.07 });
  page.drawCircle({ x: W - 60, y: 70, size: 140, color: hex('#0E7C86'), opacity: 0.07 });
  const center = (text, font, size, y, color = hex('#10201F')) => {
    const t = latin1(text);
    let sz = size;
    while (sz > 10 && font.widthOfTextAtSize(t, sz) > W - 160) sz -= 1;
    page.drawText(t, { x: W / 2 - font.widthOfTextAtSize(t, sz) / 2, y, size: sz, font, color });
  };
  page.drawText('MAHFUZ', { x: 60, y: H - 70, size: 16, font: sansB, color: hex('#0E7C86') });
  page.drawText('ACADEMY', { x: 60 + sansB.widthOfTextAtSize('MAHFUZ', 16), y: H - 70, size: 16, font: sansB, color: hex('#E8732A') });
  center('CERTIFICATE OF COMPLETION', sansB, 15, H - 135, hex('#7C3AED'));
  center('This is proudly presented to', serifR, 17, H - 180, hex('#5d6377'));
  center(s.name, serif, 44, H - 240, hex('#10201F'));
  page.drawRectangle({ x: W / 2 - 170, y: H - 255, width: 340, height: 1.5, color: hex('#E8732A') });
  center('for successfully completing the training program', serifR, 16, H - 290, hex('#5d6377'));
  center(s.course, sansB, 22, H - 325, hex('#0E7C86'));
  center([s.mode, s.dates, s.duration].filter(Boolean).join('  |  '), sans, 12, H - 352, hex('#5d6377'));
  // signature
  page.drawRectangle({ x: 90, y: 118, width: 200, height: 1, color: hex('#10201F') });
  page.drawText(latin1(s.instructor), { x: 90, y: 100, size: 13, font: sansB, color: hex('#10201F') });
  page.drawText(latin1(s.signer_title), { x: 90, y: 85, size: 10, font: sans, color: hex('#5d6377') });
  page.drawText(latin1(s.instructor), { x: 100, y: 126, size: 22, font: serif, color: hex('#1D5FAF') });
  // issue info
  page.drawText(`Issued: ${latin1(util.fmtDate(s.issued))}`, { x: W / 2 - 60, y: 100, size: 11, font: sans, color: hex('#10201F') });
  page.drawText(`Certificate ID: ${cert.uid}`, { x: W / 2 - 60, y: 85, size: 10, font: sans, color: hex('#5d6377') });
  // QR
  const url = `${certBase()}/verify/${cert.uid}`;
  const png = await QRCode.toBuffer(url, { margin: 1, width: 260, color: { dark: '#10201F', light: '#FFF9F2' } });
  const qr = await doc.embedPng(png);
  page.drawImage(qr, { x: W - 175, y: 70, width: 100, height: 100 });
  page.drawText('Scan to verify', { x: W - 160, y: 58, size: 9, font: sans, color: hex('#5d6377') });
  if (cert.status !== 'active') {
    page.drawText('REVOKED', { x: W / 2 - 150, y: H / 2 - 40, size: 90, font: sansB, color: hex('#e11d48'), opacity: 0.25 });
  }
  return Buffer.from(await doc.save());
}

module.exports = { isUid, certBase, issueCertificate, certificatePdf };
