'use strict';
/** Course organizer + logo, sponsors + logos, total hours, and the per-course certificate design. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register, adminLogin, png } = require('./helpers');
const db = require('../src/db');
const { makePdf } = require('../scripts/seed');

let admin;
test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
});
test.after(() => stop());

const logo = (color) => ({ buffer: png(48, 24, color), filename: 'logo.png', type: 'image/png' });
const base = { title: 'Branded Training Program', delivery_mode: 'physical', venue: 'Dhaka', status: 'published', start_date: '2026-01-10', end_date: '2026-03-10', total_hours: '36', cert_rule: 'completion' };
let n = 0;
async function createCourse(extra = {}, files = {}) {
  const r = await admin.postMultipart('/admin/courses', { ...base, title: `${base.title} ${++n}`, ...extra }, files);
  assert.equal(r.status, 302, String(r.text).slice(0, 300));
  return Number(r.location.split('/').pop());
}

test('new course with organizer name + logo, sponsors + logos and total hours', async () => {
  const cid = await createCourse(
    { organizer_name: 'Demo Organizer Ltd', sponsor_name_0: 'Alpha Sponsor', sponsor_name_1: 'Beta Sponsor', sponsor_name_2: '' },
    { organizer_logo: logo([10, 80, 40]), sponsor_logo_0: logo([200, 0, 0]), sponsor_logo_1: logo([0, 0, 200]) },
  );
  const c = await db.one('SELECT * FROM courses WHERE id = ?', cid);
  assert.equal(c.organizer_name, 'Demo Organizer Ltd');
  assert.ok(c.organizer_logo_id);
  assert.equal(Number(c.total_hours), 36);
  const sp = await db.all('SELECT * FROM course_sponsors WHERE course_id = ? ORDER BY position', cid);
  assert.deepEqual(sp.map((x) => x.name), ['Alpha Sponsor', 'Beta Sponsor']);
  assert.ok(sp.every((x) => x.logo_id));
  // logos are served publicly; the course page shows organizer and sponsors
  const anon = new Client();
  const img = await anon.get(`/brand/${c.organizer_logo_id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  const page = await anon.get(`/courses/${c.slug}`);
  assert.ok(page.text.includes('Demo Organizer Ltd'));
  assert.ok(page.text.includes('Alpha Sponsor'));
  assert.ok(page.text.includes('36 hours'));
  // the edit form shows them back
  const form = await admin.get(`/admin/courses/${cid}/edit`);
  assert.ok(form.text.includes('enctype="multipart/form-data"'));
  assert.ok(form.text.includes(`/brand/${sp[0].logo_id}`));
});

test('editing: rename and remove sponsors, replace and remove the organizer logo', async () => {
  const cid = await createCourse({ organizer_name: 'Org', sponsor_name_0: 'One', sponsor_name_1: 'Two' }, { organizer_logo: logo(), sponsor_logo_0: logo() });
  const sp = await db.all('SELECT * FROM course_sponsors WHERE course_id = ? ORDER BY position', cid);
  const before = await db.one('SELECT organizer_logo_id FROM courses WHERE id = ?', cid);
  let r = await admin.postMultipart(`/admin/courses/${cid}`, {
    ...base, title: 'Edited Branded', organizer_name: 'Org Renamed',
    sponsor_id_0: String(sp[0].id), sponsor_name_0: 'One Renamed',
    sponsor_id_1: String(sp[1].id), sponsor_name_1: 'Two', sponsor_remove_1: 'on',
    sponsor_name_2: 'Three',
  }, { organizer_logo: logo([1, 2, 3]) });
  assert.equal(r.status, 302);
  let c = await db.one('SELECT * FROM courses WHERE id = ?', cid);
  assert.equal(c.organizer_name, 'Org Renamed');
  assert.notEqual(c.organizer_logo_id, before.organizer_logo_id, 'logo replaced');
  let list = await db.all('SELECT * FROM course_sponsors WHERE course_id = ? ORDER BY position', cid);
  assert.deepEqual(list.map((x) => x.name), ['One Renamed', 'Three']);
  assert.equal(list[0].logo_id, sp[0].logo_id, 'existing logo kept when no new file');
  r = await admin.postMultipart(`/admin/courses/${cid}`, { ...base, title: 'Edited Branded', organizer_name: 'Org Renamed', remove_organizer_logo: 'on', sponsor_id_0: String(list[0].id), sponsor_name_0: 'One Renamed', sponsor_id_1: String(list[1].id), sponsor_name_1: 'Three' });
  c = await db.one('SELECT * FROM courses WHERE id = ?', cid);
  assert.equal(c.organizer_logo_id, null);
  list = await db.all('SELECT * FROM course_sponsors WHERE course_id = ?', cid);
  assert.equal(list.length, 2);
});

test('logos must be PNG or JPG images; nothing is saved otherwise', async () => {
  const before = (await db.one('SELECT COUNT(*) AS n FROM courses')).n;
  const r = await admin.postMultipart('/admin/courses', { ...base, title: 'Bad Logo Course', organizer_name: 'X' }, { organizer_logo: { buffer: await makePdf('Not a logo', ['x']), filename: 'logo.png', type: 'image/png' } });
  assert.equal(r.status, 400);
  assert.match(r.text, /PNG or JPG/);
  assert.equal((await db.one('SELECT COUNT(*) AS n FROM courses')).n, before);
  // content files and signatures are never served through /brand
  const pdfFile = await db.one("SELECT id FROM files WHERE scope <> 'brand' ORDER BY id LIMIT 1");
  if (pdfFile) assert.equal((await new Client().get(`/brand/${pdfFile.id}`)).status, 404);
  assert.equal((await new Client().get('/brand/abc')).status, 404);
});

test('certificate design per course: save, preview and use on issued certificates', async () => {
  const cid = await createCourse({ organizer_name: 'Design Org', sponsor_name_0: 'Gamma' }, { organizer_logo: logo(), sponsor_logo_0: logo() });
  let r = await admin.get(`/admin/courses/${cid}/certificate`);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('TOTAL HOURS'));
  assert.ok(r.text.includes('2 months (60 days)'));
  r = await admin.postMultipart(`/admin/courses/${cid}/certificate`, {
    template: 'logo_left', accent: '#7c3aed', background: '#ffffff', heading: 'CERTIFICATE', connector: 'of', kind: 'COMPLETION',
    signer_name: 'MD Hasan Mahfuz', signer_title: 'Chief Trainer', sponsor_label: 'Supported by', show_hours: 'on', show_dates: 'on', show_duration: 'on', show_organizer: 'on', show_sponsors: 'on',
  }, { signature: { buffer: png(80, 30, [0, 0, 0]), filename: 'sig.png', type: 'image/png' } });
  assert.equal(r.status, 302);
  const c = await db.one('SELECT * FROM courses WHERE id = ?', cid);
  const d = JSON.parse(c.cert_design);
  assert.equal(d.template, 'logo_left');
  assert.equal(d.accent, '#7C3AED');
  assert.equal(d.kind, 'COMPLETION');
  assert.equal(d.sponsor_label, 'Supported by');
  assert.ok(c.cert_signature_id);
  assert.equal((await db.one('SELECT scope FROM files WHERE id = ?', c.cert_signature_id)).scope, 'signature');
  assert.equal((await new Client().get(`/brand/${c.cert_signature_id}`)).status, 404, 'signature is not public');
  assert.equal((await admin.get(`/admin/courses/${cid}/certificate/signature`)).status, 200);
  r = await admin.get(`/admin/courses/${cid}/certificate/preview.pdf`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');

  // a learner completes: the snapshot carries hours, dates, duration, organizer and sponsors
  const learner = new Client();
  const email = `cert-design-${Date.now()}@test.local`;
  await register(learner, { name: 'Certified Person', email });
  const u = await db.one('SELECT id FROM users WHERE email = ?', email);
  await db.run("INSERT INTO enrollments (user_id, course_id, status, source) VALUES (?,?,'active','admin')", u.id, cid);
  const { issueCertificate } = require('../src/certificates');
  const { cert } = await issueCertificate(cid, u.id);
  const s = JSON.parse(cert.snapshot);
  assert.equal(s.hours, 36);
  assert.equal(s.start, '2026-01-10');
  assert.equal(s.end, '2026-03-10');
  assert.equal(s.duration, '2 months (60 days)');
  assert.equal(s.organizer.name, 'Design Org');
  assert.ok(s.organizer.logo);
  assert.deepEqual(s.sponsors.map((x) => x.name), ['Gamma']);
  r = await learner.get(`/me/certificates/${cert.uid}.pdf`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  r = await learner.get(`/verify/${cert.uid}`);
  assert.ok(r.text.includes('Design Org'));
  assert.ok(r.text.includes('36 hours'));

  // changing the course details and refreshing updates issued certificates
  await db.run('UPDATE courses SET total_hours = 40 WHERE id = ?', cid);
  await admin.post(`/admin/courses/${cid}/certificate/refresh`);
  assert.equal(JSON.parse((await db.one('SELECT snapshot FROM certificates WHERE id = ?', cert.id)).snapshot).hours, 40);
});

test('certificates issued before this change still render, taking the new facts from the course', async () => {
  const cid = await createCourse({ organizer_name: 'Legacy Org' });
  const learner = new Client();
  const email = `legacy-${Date.now()}@test.local`;
  await register(learner, { name: 'Legacy Person', email });
  const u = await db.one('SELECT id FROM users WHERE email = ?', email);
  await db.run("INSERT INTO certificates (uid, course_id, user_id, snapshot) VALUES (?,?,?,?)", `MA-2025-C${cid}-00001`, cid, u.id, JSON.stringify({ name: 'Legacy Person', course: 'Old title', mode: 'Online', dates: '', duration: '', instructor: 'MD Hasan Mahfuz', signer_title: 'Lead Trainer', issued: '2025-05-01' }));
  const r = await learner.get(`/me/certificates/MA-2025-C${cid}-00001.pdf`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
});

test('learners and visitors cannot change designs or upload logos', async () => {
  const cid = await createCourse();
  const c = new Client();
  await register(c, { email: `nope-${Date.now()}@test.local` });
  let r = await c.get(`/admin/courses/${cid}/certificate`);
  assert.notEqual(r.status, 200);
  r = await c.postMultipart(`/admin/courses/${cid}/certificate`, { template: 'modern' });
  assert.ok(!(await db.one('SELECT cert_design FROM courses WHERE id = ?', cid)).cert_design);
  r = await c.postMultipart(`/admin/courses/${cid}`, { ...base, title: 'Hijacked', organizer_name: 'Hacker' }, { organizer_logo: logo() });
  assert.notEqual((await db.one('SELECT organizer_name FROM courses WHERE id = ?', cid)).organizer_name, 'Hacker');
  // a multipart post without the CSRF token is refused even for the admin
  const fd = new FormData();
  fd.append('title', 'No Token');
  const res = await admin.req('POST', `/admin/courses/${cid}/certificate`, { body: fd });
  assert.equal(res.status, 403);
});

test('course thumbnail can be uploaded from the computer and survives later saves', async () => {
  const cid = await createCourse({ thumbnail: 'Training Program in Malaysia.jpeg' }, { thumbnail_file: logo([20, 60, 120]) });
  let c = await db.one('SELECT * FROM courses WHERE id = ?', cid);
  assert.match(c.thumbnail, /^\/brand\/\d+$/, 'upload wins over a typed file name');
  const img = await new Client().get(c.thumbnail);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type'), /image\/png/);
  const page = await new Client().get(`/courses/${c.slug}`);
  assert.ok(page.text.includes(`src="${c.thumbnail}"`));
  // saving the form again without a new file keeps the uploaded image
  const r = await admin.postMultipart(`/admin/courses/${cid}`, { ...base, title: c.title, thumbnail: c.thumbnail }, {});
  assert.equal(r.status, 302);
  assert.equal((await db.one('SELECT thumbnail FROM courses WHERE id = ?', cid)).thumbnail, c.thumbnail);
  // anything that is not an image is refused
  const bad = await admin.postMultipart(`/admin/courses/${cid}`, { ...base, title: c.title }, { thumbnail_file: { buffer: Buffer.from('%PDF-1.4 nope'), filename: 'x.pdf', type: 'application/pdf' } });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Thumbnail: please upload a JPG, PNG or WebP image/);
  c = await db.one('SELECT thumbnail FROM courses WHERE id = ?', cid);
  assert.match(c.thumbnail, /^\/brand\/\d+$/);
});
