'use strict';
/** Admin: courses, curriculum (modules, materials), quizzes, assignments & grading, learners, certificates. */
const express = require('express');
const multer = require('multer');
const { one, all, run, insert, tx, logActivity } = require('../src/db');
const storage = require('../src/storage');
const access = require('../src/access');
const certs = require('../src/certificates');
const notify = require('../src/notify');
const util = require('../src/util');
const att = require('../src/attendance');
const importer = require('../src/curriculum-import');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: storage.MAX_MB * 1024 * 1024, files: 1, fields: 60 } });
const log = (req, action, detail, courseId = null) => logActivity({ actorType: 'admin', actorId: res_admin(req).id, actorLabel: res_admin(req).email, action, detail, courseId, ip: req.ip });
const res_admin = (req) => req.res.locals.admin;
const flag = (v) => (v === 'on' || v === '1' || v === 'true' ? 1 : 0);
const optInt = (v) => (String(v ?? '').trim() === '' ? null : Math.max(0, util.int(v, 0)));
const optDate = (v) => (util.isDate(v) ? v : null);
const optHours = (v) => { const n = Number(String(v ?? '').trim()); return String(v ?? '').trim() === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(10000, Math.round(n * 10) / 10); };

// Organizer logo, sponsor logos and the certificate signature: small PNG/JPEG images.
const SPONSOR_SLOTS = certs.MAX_SPONSORS;
const THUMB_MB = 5;
const brandUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: THUMB_MB * 1024 * 1024, files: SPONSOR_SLOTS + 3, fields: 120 } })
  .fields([{ name: 'thumbnail_file', maxCount: 1 }, { name: 'organizer_logo', maxCount: 1 }, { name: 'signature', maxCount: 1 }, ...Array.from({ length: SPONSOR_SLOTS }, (_, i) => ({ name: `sponsor_logo_${i}`, maxCount: 1 }))]);
const fileOf = (req, field) => (req.files && req.files[field] && req.files[field][0]) || null;
/** Saves an uploaded logo; returns { id } / { error } / {} when nothing was uploaded. */
const isWebp = (b) => Boolean(b && b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP');
async function saveBrandImage(file, label, webpOk = false) {
  if (!file || !file.size) return {};
  if (!storage.isPngOrJpeg(file.buffer) && !(webpOk && isWebp(file.buffer))) return { error: `${label}: please upload a PNG or JPG image.` };
  return storage.saveFile(file.buffer, file.originalname, { allowed: ['image'], scope: 'brand' });
}

/** Organizer logo + sponsors from the course form (uploads are validated by badLogo first). */
async function saveBranding(req, courseId, current = {}) {
  const b = req.body;
  // Course thumbnail / banner uploaded from the computer: served publicly at /brand/<id>.
  const thumb = await saveBrandImage(fileOf(req, 'thumbnail_file'), 'Thumbnail', true);
  if (thumb.id) await run('UPDATE courses SET thumbnail = ? WHERE id = ?', `/brand/${thumb.id}`, courseId);
  // Replaced or removed logos are kept in storage: certificates already issued still show them.
  // organizer logo
  let logoId = current.organizer_logo_id || null;
  const up = await saveBrandImage(fileOf(req, 'organizer_logo'), 'Organizer logo');
  if (up.id || flag(b.remove_organizer_logo)) logoId = up.id || null;
  await run('UPDATE courses SET organizer_logo_id = ? WHERE id = ?', logoId, courseId);
  // sponsors
  const existing = await all('SELECT * FROM course_sponsors WHERE course_id = ?', courseId);
  const byId = new Map(existing.map((x) => [x.id, x]));
  for (let i = 0; i < SPONSOR_SLOTS; i++) {
    const sid = util.int(b[`sponsor_id_${i}`], 0);
    const cur = sid ? byId.get(sid) : null;
    const name = util.str(b[`sponsor_name_${i}`], 120);
    const file = fileOf(req, `sponsor_logo_${i}`);
    if (cur && (flag(b[`sponsor_remove_${i}`]) || (!name && !(file && file.size)))) {
      await run('DELETE FROM course_sponsors WHERE id = ?', cur.id);
      continue;
    }
    if (!name && !(file && file.size)) continue;
    const img = await saveBrandImage(file, `Sponsor ${i + 1} logo`);
    const label = name || 'Sponsor';
    if (cur) {
      await run('UPDATE course_sponsors SET name = ?, logo_id = ?, position = ? WHERE id = ?', label, img.id || cur.logo_id, i, cur.id);
    } else {
      await insert('INSERT INTO course_sponsors (course_id, name, logo_id, position) VALUES (?,?,?,?)', courseId, label, img.id || null, i);
    }
  }
  return {};
}
const sponsorsOf = (courseId) => (courseId ? all('SELECT * FROM course_sponsors WHERE course_id = ? ORDER BY position, id', courseId) : []);
const formView = async (c, error) => ({ c, cats: await all('SELECT * FROM categories ORDER BY position, name'), sponsors: await sponsorsOf(c.id), slots: SPONSOR_SLOTS, error });

function courseFields(b) {
  return {
    title: util.str(b.title, 160),
    subtitle: util.str(b.subtitle, 300),
    description: util.str(b.description, 20000),
    outcomes: util.str(b.outcomes, 5000),
    requirements: util.str(b.requirements, 3000),
    audience: util.str(b.audience, 3000),
    category_id: optInt(b.category_id),
    level: ['Beginner', 'Intermediate', 'Advanced', 'All levels'].includes(b.level) ? b.level : 'Beginner',
    language: util.str(b.language, 60) || 'Bangla & English',
    delivery_mode: ['online', 'physical', 'hybrid'].includes(b.delivery_mode) ? b.delivery_mode : 'online',
    venue: util.str(b.venue, 300),
    schedule_text: util.str(b.schedule_text, 300),
    start_date: optDate(b.start_date),
    end_date: optDate(b.end_date),
    duration_text: util.str(b.duration_text, 100),
    access_days: optInt(b.access_days) || null,
    after_end: b.after_end === 'locked' ? 'locked' : 'view_only',
    price: Math.max(0, util.int(b.price, 0)),
    sale_price: optInt(b.sale_price),
    seats: optInt(b.seats) || null,
    thumbnail: /^(https:\/\/[^\s"'<>]+|\/img\/[\w./-]+|\/brand\/\d+)$/.test(util.str(b.thumbnail, 500)) ? util.str(b.thumbnail, 500) : (/^[\w%() .-]+\.(jpe?g|png|webp|jfif)$/i.test(util.str(b.thumbnail, 200)) ? util.str(b.thumbnail, 200) : null),
    promo_video_url: storage.embedUrl(b.promo_video_url) ? util.str(b.promo_video_url, 300) : null,
    instructor_name: util.str(b.instructor_name, 100) || 'MD Hasan Mahfuz',
    status: ['draft', 'published', 'archived'].includes(b.status) ? b.status : 'draft',
    featured: flag(b.featured),
    completion_pct: util.clamp(util.int(b.completion_pct, 100), 1, 100),
    cert_rule: ['none', 'completion', 'final_quiz', 'both', 'attendance'].includes(b.cert_rule) ? b.cert_rule : 'completion',
    total_classes: util.clamp(util.int(b.total_classes, 0), 0, 365),
    attendance_min_pct: util.clamp(util.int(b.attendance_min_pct, 0), 0, 100),
    reg_open: flag(b.reg_open),
    organizer_name: util.str(b.organizer_name, 160) || null,
    total_hours: optHours(b.total_hours),
  };
}

async function uniqueSlug(table, base, id = 0) {
  let slug = util.slugify(base);
  for (let i = 2; await one(`SELECT 1 AS x FROM ${table} WHERE slug = ? AND id <> ?`, slug, id); i++) slug = `${util.slugify(base)}-${i}`;
  return slug;
}

// ---------------------------------------------------------------- courses
router.get('/courses', async (req, res) => {
  const courses = await all(`SELECT c.*, cat.name AS category,
    (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') AS learners,
    (SELECT COUNT(*) FROM modules m WHERE m.course_id = c.id) AS modules
    FROM courses c LEFT JOIN categories cat ON cat.id = c.category_id ORDER BY c.id DESC`);
  res.render('admin/courses', { title: 'Courses', courses });
});

router.get('/courses/new', async (req, res) => {
  res.render('admin/course-form', { title: 'New course', ...(await formView({ status: 'draft', delivery_mode: 'online', level: 'Beginner', completion_pct: 100, cert_rule: 'completion', reg_open: 1, after_end: 'view_only', price: 0, instructor_name: 'MD Hasan Mahfuz', language: 'Bangla & English' }, null)) });
});

const badLogo = (req) => {
  for (const list of Object.values(req.files || {})) {
    for (const f of list) {
      if (!f.size) continue;
      if (f.fieldname === 'thumbnail_file') { if (!storage.isPngOrJpeg(f.buffer) && !isWebp(f.buffer)) return 'Thumbnail: please upload a JPG, PNG or WebP image.'; continue; }
      if (!storage.isPngOrJpeg(f.buffer)) return `${f.fieldname === 'organizer_logo' ? 'Organizer logo' : 'Sponsor logo'}: please upload a PNG or JPG image.`;
      if (f.size > 2 * 1024 * 1024) return `${f.fieldname === 'organizer_logo' ? 'Organizer logo' : 'Sponsor logo'}: please keep logos under 2 MB.`;
    }
  }
  return null;
};

router.post('/courses', brandUpload, async (req, res) => {
  const f = courseFields(req.body);
  const bad = f.title.length < 3 ? 'Title is required.' : badLogo(req);
  if (bad) return res.status(400).render('admin/course-form', { title: 'New course', ...(await formView(f, bad)) });
  const slug = await uniqueSlug('courses', f.title);
  const cols = Object.keys(f);
  const id = await insert(`INSERT INTO courses (${cols.join(', ')}, slug) VALUES (${cols.map(() => '?').join(', ')}, ?)`, ...Object.values(f), slug);
  await saveBranding(req, id);
  await att.syncSessions(id, f.total_classes);
  await log(req, 'course_create', f.title, id);
  req.flash('success', 'Course created. Now add modules (days), materials, quizzes and assignments.');
  res.redirect(`/admin/courses/${id}`);
});

async function loadCourse(req, res) {
  const c = await one('SELECT * FROM courses WHERE id = ?', Number(req.params.id));
  if (!c) res.status(404).render('error', { title: 'Not found', message: 'Course not found.' });
  return c;
}

router.get('/courses/:id', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const cur = await access.curriculum(c.id, { preview: true });
  const [stats, announcements] = await Promise.all([
    one(`SELECT (SELECT COUNT(*) FROM enrollments WHERE course_id = ? AND status = 'active') AS learners,
                (SELECT COUNT(*) FROM enrollments WHERE course_id = ? AND completed_at IS NOT NULL) AS completed,
                (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.course_id = ? AND s.status = 'submitted') AS to_grade,
                (SELECT COUNT(*) FROM certificates WHERE course_id = ?) AS certs`, c.id, c.id, c.id, c.id),
    all('SELECT * FROM announcements WHERE course_id = ? ORDER BY id DESC', c.id),
  ]);
  const dups = (await importer.findDuplicates(c.id)).reduce((a, g) => a + g.length - 1, 0);
  const orphans = await importer.findOrphans(c.id);
  res.render('admin/course', { title: c.title, c, cur, stats, announcements, today: util.today(), cleanup: { dups, orphans: orphans.quizzes.length + orphans.assignments.length } });
});

router.get('/courses/:id/edit', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  res.render('admin/course-form', { title: `Edit · ${c.title}`, ...(await formView(c, null)) });
});

router.post('/courses/:id', brandUpload, async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const f = courseFields(req.body);
  const bad = f.title.length < 3 ? 'Title is required.' : badLogo(req);
  if (bad) return res.status(400).render('admin/course-form', { title: 'Edit course', ...(await formView({ ...c, ...f }, bad)) });
  const cols = Object.keys(f);
  await run(`UPDATE courses SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(f), c.id);
  // Branding fields arrive with the multipart form; a plain form post (older clients, tests) leaves them as they are.
  if (/^multipart\/form-data/i.test(req.get('content-type') || '')) await saveBranding(req, c.id, c);
  await att.syncSessions(c.id, f.total_classes);
  await log(req, 'course_update', f.title, c.id);
  req.flash('success', 'Course saved.');
  res.redirect(`/admin/courses/${c.id}`);
});

router.post('/courses/:id/delete', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const n = (await one("SELECT COUNT(*) AS n FROM enrollments WHERE course_id = ? AND status = 'active'", c.id)).n;
  if (n > 0) { req.flash('error', `This course has ${n} active learners. Archive it instead of deleting.`); return res.redirect(`/admin/courses/${c.id}`); }
  const w = (await one(`SELECT (SELECT COUNT(*) FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.course_id = ?)
    + (SELECT COUNT(*) FROM submissions s JOIN assignments x ON x.id = s.assignment_id WHERE x.course_id = ?) AS n`, c.id, c.id)).n;
  if (w > 0) { req.flash('error', `Learners have ${w} quiz attempts / assignment submissions in this course, so it cannot be deleted. Archive it instead.`); return res.redirect(`/admin/courses/${c.id}`); }
  const files = await all('SELECT file_id FROM items WHERE course_id = ? AND file_id IS NOT NULL', c.id);
  await run('DELETE FROM courses WHERE id = ?', c.id);
  for (const f of files) await storage.deleteFile(f.file_id);
  await log(req, 'course_delete', c.title);
  req.flash('success', 'Course deleted.');
  res.redirect('/admin/courses');
});

router.post('/courses/:id/announcements', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const title = util.str(req.body.title, 200);
  const body = util.str(req.body.body, 5000);
  if (title && body) await run('INSERT INTO announcements (course_id, title, body) VALUES (?,?,?)', c.id, title, body);
  req.flash('success', 'Announcement posted to all learners.');
  res.redirect(`/admin/courses/${c.id}#announcements`);
});
router.post('/announcements/:aid/delete', async (req, res) => {
  const a = await one('SELECT * FROM announcements WHERE id = ?', Number(req.params.aid));
  if (a) await run('DELETE FROM announcements WHERE id = ?', a.id);
  res.redirect(a ? `/admin/courses/${a.course_id}#announcements` : '/admin/courses');
});

// ---------------------------------------------------------------- modules (days)
function moduleFields(b) {
  return { title: util.str(b.title, 200), description: util.str(b.description, 3000), day_no: optInt(b.day_no), release_at: optDate(b.release_at), is_open: flag(b.is_open) };
}
router.post('/courses/:id/modules', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const f = moduleFields(req.body);
  if (!f.title) { req.flash('error', 'Module title is required.'); return res.redirect(`/admin/courses/${c.id}`); }
  const pos = (await one('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM modules WHERE course_id = ?', c.id)).p;
  await insert('INSERT INTO modules (course_id, title, description, day_no, release_at, is_open, position) VALUES (?,?,?,?,?,?,?)', c.id, f.title, f.description, f.day_no, f.release_at, f.is_open, pos);
  res.redirect(`/admin/courses/${c.id}`);
});
router.post('/modules/:mid', async (req, res) => {
  const m = await one('SELECT * FROM modules WHERE id = ?', Number(req.params.mid));
  if (!m) return res.redirect('/admin/courses');
  const f = moduleFields(req.body);
  await run('UPDATE modules SET title = ?, description = ?, day_no = ?, release_at = ?, is_open = ? WHERE id = ?', f.title || m.title, f.description, f.day_no, f.release_at, f.is_open, m.id);
  req.flash('success', 'Module saved.');
  res.redirect(`/admin/courses/${m.course_id}#m${m.id}`);
});
router.post('/modules/:mid/toggle', async (req, res) => {
  const m = await one('SELECT * FROM modules WHERE id = ?', Number(req.params.mid));
  if (!m) return res.redirect('/admin/courses');
  await run('UPDATE modules SET is_open = ? WHERE id = ?', m.is_open ? 0 : 1, m.id);
  await log(req, m.is_open ? 'module_close' : 'module_open', m.title, m.course_id);
  res.redirect(`/admin/courses/${m.course_id}#m${m.id}`);
});
router.post('/modules/:mid/move', async (req, res) => {
  const m = await one('SELECT * FROM modules WHERE id = ?', Number(req.params.mid));
  if (!m) return res.redirect('/admin/courses');
  const list = await all('SELECT id FROM modules WHERE course_id = ? ORDER BY position, id', m.course_id);
  const i = list.findIndex((x) => x.id === m.id);
  const j = req.body.dir === 'up' ? i - 1 : i + 1;
  if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
  for (let k = 0; k < list.length; k++) await run('UPDATE modules SET position = ? WHERE id = ?', k + 1, list[k].id);
  res.redirect(`/admin/courses/${m.course_id}#m${m.id}`);
});
// ---------------------------------------------------------------- order of materials, quizzes and assignments
// Each type is ordered within its module (materials, then assignments, then quizzes, as learners see them).
const ENTRY_TABLES = { item: 'items', quiz: 'quizzes', assignment: 'assignments' };
async function siblings(table, e) {
  return e.module_id == null
    ? all(`SELECT id FROM ${table} WHERE course_id = ? AND module_id IS NULL ORDER BY position, id`, e.course_id)
    : all(`SELECT id FROM ${table} WHERE course_id = ? AND module_id = ? ORDER BY position, id`, e.course_id, e.module_id);
}
async function saveOrder(table, ids) {
  await tx(async (t) => { for (let k = 0; k < ids.length; k++) await t.run(`UPDATE ${table} SET position = ? WHERE id = ?`, k + 1, ids[k]); });
}
const entryBack = (e) => `/admin/courses/${e.course_id}#m${e.module_id || 'final'}`;
router.post('/entries/:type/:id/move', async (req, res) => {
  const table = ENTRY_TABLES[req.params.type];
  const e = table && await one(`SELECT id, course_id, module_id FROM ${table} WHERE id = ?`, Number(req.params.id));
  if (!e) return res.redirect('/admin/courses');
  const ids = (await siblings(table, e)).map((x) => x.id);
  const i = ids.indexOf(e.id);
  const j = { up: i - 1, down: i + 1, top: 0, bottom: ids.length - 1 }[req.body.dir] ?? i;
  if (j >= 0 && j < ids.length && j !== i) { ids.splice(i, 1); ids.splice(j, 0, e.id); await saveOrder(table, ids); }
  res.redirect(entryBack(e));
});
/** Drag-and-drop: the full new order of one type in one module, as a comma-separated id list. */
router.post('/entries/:type/order', async (req, res) => {
  const table = ENTRY_TABLES[req.params.type];
  const wanted = String(req.body.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const e = table && wanted.length && await one(`SELECT id, course_id, module_id FROM ${table} WHERE id = ?`, wanted[0]);
  if (!e) return res.redirect('/admin/courses');
  const ids = (await siblings(table, e)).map((x) => x.id);
  const known = new Set(ids);
  const order = [...new Set(wanted.filter((id) => known.has(id)))];
  ids.forEach((id) => { if (!order.includes(id)) order.push(id); });
  await saveOrder(table, order);
  req.flash('success', 'Order saved.');
  res.redirect(entryBack(e));
});
router.post('/modules/:mid/delete', async (req, res) => {
  const m = await one('SELECT * FROM modules WHERE id = ?', Number(req.params.mid));
  if (!m) return res.redirect('/admin/courses');
  // quizzes and assignments go with the module (otherwise they would show up as loose course-level items)
  let files;
  try {
    files = await tx((t) => importer.deleteModule(t, m.id));
  } catch (e) {
    if (e.code !== 'LEARNER_WORK') throw e;
    req.flash('error', e.message);
    return res.redirect(`/admin/courses/${m.course_id}`);
  }
  for (const f of files) await storage.deleteFile(f);
  await log(req, 'module_delete', m.title, m.course_id);
  req.flash('success', 'Module deleted with its materials, quiz and assignment.');
  res.redirect(`/admin/courses/${m.course_id}`);
});

// ---------------------------------------------------------------- items (materials)
const KINDS = ['pdf', 'video', 'doc', 'embed', 'text', 'link'];
async function modulesOf(cid) { return all('SELECT id, title, day_no FROM modules WHERE course_id = ? ORDER BY position, id', cid); }

router.get('/courses/:id/items/new', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  res.render('admin/item-form', { title: 'Add material', c, it: { module_id: optInt(req.query.module), kind: req.query.kind || 'pdf', required: 1, published: 1 }, modules: await modulesOf(c.id), file: null, error: null });
});

async function saveItem(req, res, existing) {
  const c = await one('SELECT * FROM courses WHERE id = ?', existing ? existing.course_id : Number(req.params.id));
  if (!c) return res.redirect('/admin/courses');
  const b = req.body;
  const it = {
    module_id: optInt(b.module_id), title: util.str(b.title, 200), description: util.str(b.description, 3000),
    kind: KINDS.includes(b.kind) ? b.kind : 'pdf', url: util.str(b.url, 500) || null, body: util.str(b.body, 50000) || null,
    duration_min: optInt(b.duration_min), is_preview: flag(b.is_preview), required: flag(b.required), published: flag(b.published),
  };
  const fail = async (error) => res.status(400).render('admin/item-form', { title: 'Material', c, it: { ...existing, ...it }, modules: await modulesOf(c.id), file: null, error });
  if (it.module_id && !(await one('SELECT 1 AS x FROM modules WHERE id = ? AND course_id = ?', it.module_id, c.id))) return fail('Invalid module.');
  if (!it.title) return fail('Title is required.');
  if (it.kind === 'embed' && !storage.embedUrl(it.url)) return fail('Use a YouTube, Vimeo or Bunny Stream link for embedded videos.');
  if (it.kind === 'link' && !/^https:\/\/[^\s"'<>]+$/.test(it.url || '')) return fail('Use an https:// link.');
  let fileId = existing ? existing.file_id : null;
  if (req.file) {
    const allowed = { pdf: ['pdf'], video: ['video'], doc: ['docx', 'pdf'] }[it.kind];
    if (!allowed) return fail('This material type does not take a file.');
    const r = await storage.saveFile(req.file.buffer, req.file.originalname, { allowed });
    if (r.error) return fail(r.error);
    if (fileId) await storage.deleteFile(fileId);
    fileId = r.id;
  }
  if (['pdf', 'video', 'doc'].includes(it.kind) && !fileId) return fail('Please choose a file to upload.');
  if (existing) {
    await run(`UPDATE items SET module_id = ?, title = ?, description = ?, kind = ?, url = ?, body = ?, duration_min = ?, is_preview = ?, required = ?, published = ?, file_id = ? WHERE id = ?`,
      it.module_id, it.title, it.description, it.kind, it.url, it.body, it.duration_min, it.is_preview, it.required, it.published, fileId, existing.id);
  } else {
    const pos = (await one('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM items WHERE course_id = ?', c.id)).p;
    await insert(`INSERT INTO items (course_id, module_id, title, description, kind, url, body, duration_min, is_preview, required, published, file_id, position) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      c.id, it.module_id, it.title, it.description, it.kind, it.url, it.body, it.duration_min, it.is_preview, it.required, it.published, fileId, pos);
  }
  await log(req, existing ? 'item_update' : 'item_create', it.title, c.id);
  req.flash('success', 'Material saved.');
  res.redirect(`/admin/courses/${c.id}${it.module_id ? '#m' + it.module_id : ''}`);
}
router.post('/courses/:id/items', upload.single('file'), (req, res) => saveItem(req, res, null));
router.get('/items/:iid/edit', async (req, res) => {
  const it = await one('SELECT * FROM items WHERE id = ?', Number(req.params.iid));
  if (!it) return res.redirect('/admin/courses');
  const c = await one('SELECT * FROM courses WHERE id = ?', it.course_id);
  res.render('admin/item-form', { title: 'Edit material', c, it, modules: await modulesOf(c.id), file: it.file_id ? await storage.fileMeta(it.file_id) : null, error: null });
});
router.post('/items/:iid', upload.single('file'), async (req, res) => {
  const it = await one('SELECT * FROM items WHERE id = ?', Number(req.params.iid));
  if (!it) return res.redirect('/admin/courses');
  return saveItem(req, res, it);
});
router.post('/items/:iid/delete', async (req, res) => {
  const it = await one('SELECT * FROM items WHERE id = ?', Number(req.params.iid));
  if (!it) return res.redirect('/admin/courses');
  await run('DELETE FROM items WHERE id = ?', it.id);
  await storage.deleteFile(it.file_id);
  res.redirect(`/admin/courses/${it.course_id}`);
});

// ---------------------------------------------------------------- quizzes
function quizFields(b) {
  return {
    module_id: optInt(b.module_id), title: util.str(b.title, 200), description: util.str(b.description, 3000),
    is_final: flag(b.is_final), required: flag(b.required), time_limit_min: util.clamp(util.int(b.time_limit_min, 15), 1, 600),
    pass_pct: util.clamp(util.int(b.pass_pct, 60), 1, 100), max_attempts: util.clamp(util.int(b.max_attempts, 2), 0, 50),
    questions_per_attempt: optInt(b.questions_per_attempt) || null, max_violations: util.clamp(util.int(b.max_violations, 3), 0, 50),
    show_answers: ['never', 'after_submit', 'after_pass', 'after_final_attempt'].includes(b.show_answers) ? b.show_answers : 'after_submit',
    published: flag(b.published), is_open: flag(b.is_open),
  };
}
router.get('/courses/:id/quizzes/new', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  res.render('admin/quiz-form', { title: 'New quiz', c, q: { module_id: optInt(req.query.module), is_final: req.query.final ? 1 : 0, required: 1, time_limit_min: 15, pass_pct: 60, max_attempts: 2, max_violations: 3, show_answers: 'after_submit', published: 1, is_open: 1 }, modules: await modulesOf(c.id) });
});
router.post('/courses/:id/quizzes', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const f = quizFields(req.body);
  if (!f.title) { req.flash('error', 'Quiz title is required.'); return res.redirect(`/admin/courses/${c.id}/quizzes/new`); }
  if (f.module_id && !(await one('SELECT 1 AS x FROM modules WHERE id = ? AND course_id = ?', f.module_id, c.id))) f.module_id = null;
  const cols = Object.keys(f);
  const id = await insert(`INSERT INTO quizzes (course_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`, c.id, ...Object.values(f));
  req.flash('success', 'Quiz created. Add questions below.');
  res.redirect(`/admin/quizzes/${id}`);
});
async function loadQuiz(req) { return one('SELECT * FROM quizzes WHERE id = ?', Number(req.params.qid)); }
router.get('/quizzes/:qid', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const c = await one('SELECT * FROM courses WHERE id = ?', q.course_id);
  const questions = (await all('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY position, id', q.id)).map((x) => ({ ...x, options: JSON.parse(x.options), multi: require('../src/quiz-engine').multiOf(x) }));
  const live = await one(`SELECT COUNT(*) FILTER (WHERE status = 'in_progress') AS running, COUNT(*) FILTER (WHERE status IN ('submitted', 'auto_submitted')) AS done,
      COUNT(*) FILTER (WHERE passed = 1 AND status <> 'voided') AS passed FROM quiz_attempts WHERE quiz_id = ?`, q.id);
  res.render('admin/quiz', { title: q.title, q, c, questions, live, modules: await modulesOf(c.id) });
});
router.post('/quizzes/:qid', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const f = quizFields(req.body);
  if (f.module_id && !(await one('SELECT 1 AS x FROM modules WHERE id = ? AND course_id = ?', f.module_id, q.course_id))) f.module_id = null;
  f.title = f.title || q.title;
  const cols = Object.keys(f);
  await run(`UPDATE quizzes SET ${cols.map((k) => `${k} = ?`).join(', ')}${f.is_open && !Number(q.is_open) ? ', opened_at = now()' : ''} WHERE id = ?`, ...Object.values(f), q.id);
  if (Boolean(f.is_open) !== Boolean(Number(q.is_open))) await log(req, f.is_open ? 'quiz_open' : 'quiz_close', f.title, q.course_id);
  req.flash('success', 'Quiz settings saved.');
  res.redirect(`/admin/quizzes/${q.id}`);
});
/** One-click open / close: learners can start an open quiz; attempts already running finish normally when it closes. */
router.post('/quizzes/:qid/open', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const open = req.body.open === '1';
  if (open) {
    const n = (await one('SELECT COUNT(*) AS n FROM quiz_questions WHERE quiz_id = ?', q.id)).n;
    if (!n) { req.flash('error', 'Add questions before opening this quiz.'); return res.redirect(`/admin/quizzes/${q.id}`); }
    await run('UPDATE quizzes SET is_open = 1, published = 1, opened_at = now() WHERE id = ?', q.id);
  } else {
    await run('UPDATE quizzes SET is_open = 0 WHERE id = ?', q.id);
  }
  await log(req, open ? 'quiz_open' : 'quiz_close', q.title, q.course_id);
  req.flash('success', open ? `"${q.title}" is now OPEN. Learners can start it.` : `"${q.title}" is now CLOSED. New attempts cannot start; running attempts finish normally.`);
  res.redirect(req.body.back === 'course' ? `/admin/courses/${q.course_id}` : `/admin/quizzes/${q.id}`);
});
router.post('/quizzes/:qid/delete', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const n = (await one('SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = ?', q.id)).n;
  if (n > 0) {
    req.flash('error', `"${q.title}" has ${n} learner attempt${n === 1 ? '' : 's'}, so it cannot be deleted. Unpublish it instead to hide it from learners.`);
    return res.redirect(`/admin/quizzes/${q.id}`);
  }
  await run('DELETE FROM quizzes WHERE id = ?', q.id);
  await log(req, 'quiz_delete', q.title, q.course_id);
  res.redirect(`/admin/courses/${q.course_id}`);
});
router.post('/quizzes/:qid/questions', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const options = [0, 1, 2, 3, 4, 5].map((i) => util.str(req.body[`opt${i}`], 500)).filter(Boolean);
  const correct = util.int(req.body.correct, -1);
  const text = util.str(req.body.question, 2000);
  if (!text || options.length < 2 || correct < 0 || correct >= options.length) { req.flash('error', 'A question needs text, at least 2 options and the correct option.'); return res.redirect(`/admin/quizzes/${q.id}`); }
  const pos = (await one('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM quiz_questions WHERE quiz_id = ?', q.id)).p;
  await insert('INSERT INTO quiz_questions (quiz_id, question, options, correct, points, explanation, position) VALUES (?,?,?,?,?,?,?)', q.id, text, JSON.stringify(options), correct, util.clamp(util.int(req.body.points, 1), 1, 100), util.str(req.body.explanation, 2000) || null, pos);
  res.redirect(`/admin/quizzes/${q.id}#questions`);
});
/**
 * Bulk import, one question per block separated by a blank line:
 *   Question text
 *   A) option
 *   *B) correct option (prefix *)
 *   C) option
 *   Explanation: optional
 */
function parseBulk(text) {
  const out = [];
  for (const block of String(text || '').split(/\r?\n\s*\r?\n/)) {
    const ls = block.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (ls.length < 3) continue;
    const opts = [];
    const corrects = [];
    let expl = null;
    const qtext = [];
    for (const l of ls) {
      const m = /^(\*)?\s*([A-Fa-f])[).:-]\s*(.+)$/.exec(l);
      const e = /^explanation\s*:\s*(.+)$/i.exec(l);
      if (e) expl = e[1];
      else if (m && qtext.length) { if (m[1]) corrects.push(opts.length); opts.push(m[3]); }
      else if (!opts.length) qtext.push(l);
    }
    // Several options marked * make a multiple-select question: all of them are needed for the mark.
    if (qtext.length && opts.length >= 2 && corrects.length) out.push({ question: qtext.join(' '), options: opts, correct: corrects[0], multi: corrects.length > 1 ? corrects : null, explanation: expl });
  }
  return out;
}
router.post('/quizzes/:qid/import', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const list = parseBulk(util.str(req.body.bulk, 200000));
  let pos = (await one('SELECT COALESCE(MAX(position), 0) AS p FROM quiz_questions WHERE quiz_id = ?', q.id)).p;
  for (const x of list) await insert('INSERT INTO quiz_questions (quiz_id, question, options, correct, correct_multi, explanation, position) VALUES (?,?,?,?,?,?,?)', q.id, x.question.slice(0, 2000), JSON.stringify(x.options.map((o) => o.slice(0, 500))), x.correct, x.multi ? JSON.stringify(x.multi) : null, x.explanation, ++pos);
  req.flash(list.length ? 'success' : 'error', list.length ? `${list.length} questions imported.` : 'No questions found. Check the format (mark the correct option with *).');
  res.redirect(`/admin/quizzes/${q.id}#questions`);
});
router.post('/questions/:id/delete', async (req, res) => {
  const x = await one('SELECT * FROM quiz_questions WHERE id = ?', Number(req.params.id));
  if (x) await run('DELETE FROM quiz_questions WHERE id = ?', x.id);
  res.redirect(x ? `/admin/quizzes/${x.quiz_id}#questions` : '/admin/courses');
});
router.get('/quizzes/:qid/attempts', async (req, res) => {
  const q = await loadQuiz(req);
  if (!q) return res.redirect('/admin/courses');
  const attempts = await all(`SELECT a.*, u.name, u.email FROM quiz_attempts a JOIN users u ON u.id = a.user_id WHERE a.quiz_id = ? ORDER BY a.id DESC LIMIT 500`, q.id);
  const events = await all(`SELECT v.* FROM quiz_violations v JOIN quiz_attempts a ON a.id = v.attempt_id WHERE a.quiz_id = ? ORDER BY v.id`, q.id);
  const byAttempt = {};
  for (const e of events) (byAttempt[e.attempt_id] = byAttempt[e.attempt_id] || []).push(e);
  res.render('admin/attempts', { title: `Attempts · ${q.title}`, q, attempts, byAttempt, VIOLATIONS: require('../src/quiz-engine').VIOLATIONS });
});
router.post('/attempts/:aid/void', async (req, res) => {
  const a = await one('SELECT * FROM quiz_attempts WHERE id = ?', Number(req.params.aid));
  if (!a) return res.redirect('/admin/courses');
  await run("UPDATE quiz_attempts SET status = 'voided', end_reason = COALESCE(end_reason, '') || ' / voided by admin' WHERE id = ?", a.id);
  await log(req, 'attempt_void', `attempt ${a.id} (user ${a.user_id})`);
  req.flash('success', 'Attempt voided. The learner gets that attempt back.');
  res.redirect(`/admin/quizzes/${a.quiz_id}/attempts`);
});

// ---------------------------------------------------------------- assignments & grading
function assignFields(b) {
  return {
    module_id: optInt(b.module_id), title: util.str(b.title, 200), instructions: util.str(b.instructions, 20000),
    max_marks: util.clamp(util.int(b.max_marks, 10), 1, 1000), pass_marks: util.clamp(util.int(b.pass_marks, 0), 0, 1000),
    due_at: optDate(b.due_at), required: flag(b.required), allow_resubmit: flag(b.allow_resubmit), allow_file: flag(b.allow_file), published: flag(b.published),
  };
}
router.get('/courses/:id/assignments/new', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  res.render('admin/assignment-form', { title: 'New assignment', c, a: { module_id: optInt(req.query.module), max_marks: 10, pass_marks: 5, required: 1, allow_resubmit: 1, allow_file: 1, published: 1 }, modules: await modulesOf(c.id) });
});
router.post('/courses/:id/assignments', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const f = assignFields(req.body);
  if (!f.title) { req.flash('error', 'Title is required.'); return res.redirect(`/admin/courses/${c.id}/assignments/new`); }
  if (f.module_id && !(await one('SELECT 1 AS x FROM modules WHERE id = ? AND course_id = ?', f.module_id, c.id))) f.module_id = null;
  f.pass_marks = Math.min(f.pass_marks, f.max_marks);
  const cols = Object.keys(f);
  await insert(`INSERT INTO assignments (course_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`, c.id, ...Object.values(f));
  req.flash('success', 'Assignment created.');
  res.redirect(`/admin/courses/${c.id}`);
});
router.get('/assignments/:aid/edit', async (req, res) => {
  const a = await one('SELECT * FROM assignments WHERE id = ?', Number(req.params.aid));
  if (!a) return res.redirect('/admin/courses');
  const c = await one('SELECT * FROM courses WHERE id = ?', a.course_id);
  res.render('admin/assignment-form', { title: 'Edit assignment', c, a, modules: await modulesOf(c.id) });
});
router.post('/assignments/:aid', async (req, res) => {
  const a = await one('SELECT * FROM assignments WHERE id = ?', Number(req.params.aid));
  if (!a) return res.redirect('/admin/courses');
  const f = assignFields(req.body);
  f.title = f.title || a.title;
  if (f.module_id && !(await one('SELECT 1 AS x FROM modules WHERE id = ? AND course_id = ?', f.module_id, a.course_id))) f.module_id = null;
  f.pass_marks = Math.min(f.pass_marks, f.max_marks);
  const cols = Object.keys(f);
  await run(`UPDATE assignments SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(f), a.id);
  req.flash('success', 'Assignment saved.');
  res.redirect(`/admin/courses/${a.course_id}`);
});
router.post('/assignments/:aid/delete', async (req, res) => {
  const a = await one('SELECT * FROM assignments WHERE id = ?', Number(req.params.aid));
  if (!a) return res.redirect('/admin/courses');
  const n = (await one('SELECT COUNT(*) AS n FROM submissions WHERE assignment_id = ?', a.id)).n;
  if (n > 0) {
    req.flash('error', `"${a.title}" has ${n} learner submission${n === 1 ? '' : 's'}, so it cannot be deleted. Unpublish it instead to hide it from learners.`);
    return res.redirect(`/admin/courses/${a.course_id}`);
  }
  await run('DELETE FROM assignments WHERE id = ?', a.id);
  await log(req, 'assignment_delete', a.title, a.course_id);
  res.redirect(`/admin/courses/${a.course_id}`);
});
router.get('/assignments/:aid/submissions', async (req, res) => {
  const a = await one('SELECT * FROM assignments WHERE id = ?', Number(req.params.aid));
  if (!a) return res.redirect('/admin/courses');
  const c = await one('SELECT id, title FROM courses WHERE id = ?', a.course_id);
  const subs = await all(`SELECT s.*, u.name, u.email, f.name AS file_name, f.kind AS file_kind, f.html AS file_html FROM submissions s JOIN users u ON u.id = s.user_id
     LEFT JOIN files f ON f.id = s.file_id WHERE s.assignment_id = ? ORDER BY (s.status = 'submitted') DESC, s.submitted_at DESC`, a.id);
  res.render('admin/submissions', { title: `Submissions · ${a.title}`, a, c, subs });
});
router.get('/submissions', async (req, res) => {
  const subs = await all(`SELECT s.id, s.submitted_at, u.name, a.title, a.id AS assignment_id, c.title AS course FROM submissions s JOIN users u ON u.id = s.user_id
     JOIN assignments a ON a.id = s.assignment_id JOIN courses c ON c.id = a.course_id WHERE s.status = 'submitted' ORDER BY s.submitted_at LIMIT 300`);
  res.render('admin/to-grade', { title: 'Submissions to grade', subs });
});
router.post('/submissions/:sid/grade', async (req, res) => {
  const s = await one('SELECT * FROM submissions WHERE id = ?', Number(req.params.sid));
  if (!s) return res.redirect('/admin/courses');
  const a = await one('SELECT * FROM assignments WHERE id = ?', s.assignment_id);
  const action = req.body.action === 'return' ? 'returned' : 'graded';
  const marks = util.clamp(util.int(req.body.marks, 0), 0, a.max_marks);
  const feedback = util.str(req.body.feedback, 5000) || null;
  await run('UPDATE submissions SET status = ?, marks = ?, feedback = ?, graded_at = now() WHERE id = ?', action, action === 'graded' ? marks : null, feedback, s.id);
  await log(req, action === 'graded' ? 'assignment_grade' : 'assignment_return', `${a.title}: user ${s.user_id} ${action === 'graded' ? marks + '/' + a.max_marks : 'returned for resubmission'}`, a.course_id);
  const user = await one('SELECT id, name, email FROM users WHERE id = ?', s.user_id);
  if (action === 'graded') notify.graded(user, a, { marks, feedback }).catch(() => {});
  await access.syncCompletion(s.user_id, a.course_id);
  req.flash('success', action === 'graded' ? 'Marked.' : 'Returned to the learner for resubmission.');
  res.redirect(`/admin/assignments/${a.id}/submissions`);
});

// ---------------------------------------------------------------- learners & certificates
router.get('/courses/:id/learners', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const rows = await all(`SELECT e.*, u.name, u.email, u.phone, ce.uid AS cert_uid, ce.status AS cert_status FROM enrollments e JOIN users u ON u.id = e.user_id
     LEFT JOIN certificates ce ON ce.course_id = e.course_id AND ce.user_id = e.user_id WHERE e.course_id = ? ORDER BY e.id DESC`, c.id);
  for (const r of rows) {
    r.progress = r.status === 'active' ? (await access.curriculum(c.id, { userId: r.user_id })).progress : null;
    r.attendancePct = await att.pctFor(c, r.user_id);
  }
  res.render('admin/learners', { title: `Learners · ${c.title}`, c, rows, today: util.today() });
});
router.get('/courses/:id/learners.csv', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const rows = await all(`SELECT e.*, u.name, u.email, u.phone FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? ORDER BY e.id`, c.id);
  const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const lines = [['Name', 'Email', 'Mobile', 'Status', 'Source', 'Enrolled', 'Expires', 'Progress %', 'Completed'].map(csvCell).join(',')];
  for (const r of rows) {
    const p = r.status === 'active' ? (await access.curriculum(c.id, { userId: r.user_id })).progress.pct : '';
    lines.push([r.name, r.email, r.phone, r.status, r.source, util.fmtDate(r.enrolled_at), r.expires_at, p, r.completed_at ? 'yes' : 'no'].map(csvCell).join(','));
  }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="learners-${c.slug}.csv"` }).send('﻿' + lines.join('\r\n'));
});
router.post('/courses/:id/learners/add', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const email = util.str(req.body.email, 254).toLowerCase();
  let u = await one('SELECT * FROM users WHERE email = ?', email);
  if (!u && util.isEmail(email) && util.str(req.body.name, 100).length >= 2) {
    const bcrypt = require('bcryptjs');
    const id = await insert('INSERT INTO users (name, email, password_hash) VALUES (?,?,?)', util.str(req.body.name, 100), email, bcrypt.hashSync(util.randomToken(16), 10));
    u = await one('SELECT * FROM users WHERE id = ?', id);
  }
  if (!u) { req.flash('error', 'No account with that email. Enter a name too to create one (they can set a password with "Forgot password").'); return res.redirect(`/admin/courses/${c.id}/learners`); }
  await run(`INSERT INTO enrollments (user_id, course_id, status, source, expires_at) VALUES (?,?, 'active', 'admin', ?)
    ON CONFLICT (user_id, course_id) DO UPDATE SET status = 'active'`, u.id, c.id, access.expiryFor(c, util.today()));
  await log(req, 'enroll_admin', `${u.email} → ${c.title}`, c.id);
  notify.enrolled(u, c).catch(() => {});
  req.flash('success', `${u.name} enrolled.`);
  res.redirect(`/admin/courses/${c.id}/learners`);
});
router.post('/enrollments/:eid', async (req, res) => {
  const e = await one('SELECT * FROM enrollments WHERE id = ?', Number(req.params.eid));
  if (!e) return res.redirect('/admin/courses');
  const act = req.body.action;
  if (act === 'cancel') await run("UPDATE enrollments SET status = 'cancelled' WHERE id = ?", e.id);
  if (act === 'activate') await run("UPDATE enrollments SET status = 'active' WHERE id = ?", e.id);
  if (act === 'extend') await run('UPDATE enrollments SET expires_at = ? WHERE id = ?', optDate(req.body.expires_at), e.id);
  if (act === 'certificate') {
    const r = await certs.issueCertificate(e.course_id, e.user_id, { refresh: true });
    req.flash(r.error ? 'error' : 'success', r.error || `Certificate ${r.cert.uid} issued.`);
  }
  if (act === 'revoke') await run("UPDATE certificates SET status = 'revoked' WHERE course_id = ? AND user_id = ?", e.course_id, e.user_id);
  await log(req, 'enrollment_' + String(act).slice(0, 20), `enrollment ${e.id}`, e.course_id);
  res.redirect(`/admin/courses/${e.course_id}/learners`);
});
router.get('/learners/:uid/progress/:cid', async (req, res) => {
  const u = await one('SELECT id, name, email FROM users WHERE id = ?', Number(req.params.uid));
  const c = await one('SELECT * FROM courses WHERE id = ?', Number(req.params.cid));
  if (!u || !c) return res.redirect('/admin/courses');
  const cur = await access.curriculum(c.id, { userId: u.id, preview: true });
  const attempts = await all('SELECT a.*, q.title FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE a.user_id = ? AND q.course_id = ? ORDER BY a.id DESC', u.id, c.id);
  res.render('admin/learner-progress', { title: `${u.name} · ${c.title}`, u, c, cur, attempts });
});
router.get('/certificates', async (req, res) => {
  const list = await all(`SELECT ce.*, u.name, u.email, c.title FROM certificates ce JOIN users u ON u.id = ce.user_id JOIN courses c ON c.id = ce.course_id ORDER BY ce.id DESC LIMIT 500`);
  res.render('admin/certificates', { title: 'Certificates', list });
});
router.get('/certificates/:uid.pdf', async (req, res, next) => {
  const c = await one('SELECT * FROM certificates WHERE uid = ?', String(req.params.uid));
  if (!c) return next();
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${c.uid}.pdf"`, 'Cache-Control': 'no-store' }).send(await certs.certificatePdf(c));
});

// ---------------------------------------------------------------- import curriculum from a Word course guide
const docxUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 10 } }).single('file');
router.post('/courses/:id/dedupe', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const r = await importer.removeDuplicates(c.id);
  await log(req, 'curriculum_dedupe', `${r.modules} modules, ${r.quizzes} quizzes, ${r.assignments} assignments`, c.id);
  req.flash('success', `Removed ${r.modules} duplicate class${r.modules === 1 ? '' : 'es'}${r.quizzes || r.assignments ? ` and ${r.quizzes} leftover quizzes / ${r.assignments} assignments` : ''}. One copy of each class is kept.${r.kept ? ` ${r.kept} duplicate cop${r.kept === 1 ? 'y was' : 'ies were'} kept because learners submitted quizzes or assignments in them: unpublish or close them instead.` : ''}`);
  res.redirect(`/admin/courses/${c.id}`);
});
router.get('/courses/:id/import', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const days = await all('SELECT day_no FROM modules WHERE course_id = ? AND day_no IS NOT NULL ORDER BY day_no', c.id);
  res.render('admin/import', { title: `Import curriculum · ${c.title}`, c, days: days.map((d) => d.day_no) });
});
router.post('/courses/:id/import', docxUpload, async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const back = `/admin/courses/${c.id}/import`;
  if (!req.file || storage.sniffKind(req.file.buffer) !== 'docx') { req.flash('error', 'Please choose a Word (.docx) course guide.'); return res.redirect(back); }
  let parsed;
  try { parsed = await importer.parseDocx(req.file.buffer); } catch { parsed = { classes: [] }; }
  if (!parsed.classes.length) { req.flash('error', 'No classes found. Each class must start with a Heading 2 like "Class 1: Title".'); return res.redirect(back); }
  const r = await importer.importCurriculum(c.id, parsed, { mode: req.body.mode === 'replace' ? 'replace' : 'skip', openNow: flag(req.body.open_now) });
  await log(req, 'curriculum_import', `${req.file.originalname}: ${r.created} new, ${r.replaced} replaced, ${r.skipped} skipped${r.protected ? ` (${r.protected} protected)` : ''}`, c.id);
  req.flash('success', `Imported ${r.created + r.replaced} classes (${r.created} new${r.replaced ? `, ${r.replaced} replaced` : ''}${r.skipped ? `, ${r.skipped} skipped because they already exist` : ''}${r.protected ? `; ${r.protected} of those were not replaced because learners already submitted quizzes or assignments in them` : ''}) with ${r.assignments} assignments and ${r.quizzes} quizzes (${r.questions} questions). Set each class's date and open it when ready.`);
  res.redirect(`/admin/courses/${c.id}`);
});

// ---------------------------------------------------------------- certificate design (per course)
router.get('/courses/:id/certificate', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  res.render('admin/certificate-design', { title: `Certificate design · ${c.title}`, c, d: certs.normalizeDesign(c.cert_design), templates: certs.TEMPLATES, sponsors: await sponsorsOf(c.id), facts: certs.certFacts({ hours: c.total_hours, start: c.start_date, end: c.end_date, duration: c.duration_text }, certs.normalizeDesign(c.cert_design)), error: null });
});
router.post('/courses/:id/certificate', brandUpload, async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const sig = fileOf(req, 'signature');
  if (sig && sig.size && !storage.isPngOrJpeg(sig.buffer)) {
    req.flash('error', 'Signature: please upload a PNG or JPG image.');
    return res.redirect(`/admin/courses/${c.id}/certificate`);
  }
  const d = certs.designFromForm(req.body);
  let sigId = c.cert_signature_id || null;
  if (sig && sig.size) sigId = (await storage.saveFile(sig.buffer, sig.originalname, { allowed: ['image'], scope: 'signature' })).id || sigId;
  else if (flag(req.body.remove_signature)) sigId = null;
  await run('UPDATE courses SET cert_design = ?, cert_signature_id = ? WHERE id = ?', JSON.stringify(d), sigId, c.id);
  await log(req, 'certificate_design', c.title, c.id);
  req.flash('success', 'Certificate design saved. Open the preview to check it.');
  res.redirect(`/admin/courses/${c.id}/certificate`);
});
router.get('/courses/:id/certificate/signature', async (req, res, next) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const f = c.cert_signature_id ? await storage.fileMeta(c.cert_signature_id) : null;
  if (!f) return next();
  await storage.streamFile(f, req, res);
});
router.get('/courses/:id/certificate/preview.pdf', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="certificate-preview-${c.id}.pdf"`, 'Cache-Control': 'no-store' }).send(await certs.previewPdf(c));
});
/** Re-issues every active certificate of the course with the current course facts (hours, dates, organizer, sponsors). */
router.post('/courses/:id/certificate/refresh', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const list = await all("SELECT user_id FROM certificates WHERE course_id = ? AND status = 'active'", c.id);
  for (const x of list) await certs.issueCertificate(c.id, x.user_id, { refresh: true });
  await log(req, 'certificate_refresh', `${list.length} certificates`, c.id);
  req.flash('success', `${list.length} certificate${list.length === 1 ? '' : 's'} updated with the current course details.`);
  res.redirect(`/admin/courses/${c.id}/certificate`);
});

// ---------------------------------------------------------------- class attendance
async function loadSession(req) { return one('SELECT * FROM class_sessions WHERE id = ?', Number(req.params.sid)); }
const backTo = (s) => `/admin/courses/${s.course_id}/attendance#c${s.class_no}`;

router.get('/courses/:id/attendance', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const sessions = await all('SELECT * FROM class_sessions WHERE course_id = ? ORDER BY class_no', c.id);
  const learners = await all("SELECT u.id, u.name, u.email FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? AND e.status = 'active' ORDER BY u.name", c.id);
  const records = await all('SELECT a.*, u.name, u.email FROM attendance a JOIN class_sessions s ON s.id = a.session_id JOIN users u ON u.id = a.user_id WHERE s.course_id = ? ORDER BY a.submitted_at', c.id);
  const grid = {};
  for (const r of records) grid[`${r.user_id}:${r.session_id}`] = r;
  const pending = records.filter((r) => r.status === 'pending');
  const totals = Object.fromEntries(learners.map((l) => [l.id, att.summary(c.total_classes, records.filter((r) => r.user_id === l.id && r.status === 'approved').length)]));
  res.render('admin/attendance', { title: `Attendance · ${c.title}`, c, sessions, learners, grid, pending, totals, windowOpen: att.windowOpen, now: new Date() });
});
router.post('/sessions/:sid', async (req, res) => {
  const s = await loadSession(req);
  if (!s) return res.redirect('/admin/courses');
  await run('UPDATE class_sessions SET title = ?, held_on = ? WHERE id = ?', util.str(req.body.title, 200) || s.title, optDate(req.body.held_on), s.id);
  res.redirect(backTo(s));
});
router.post('/sessions/:sid/open', async (req, res) => {
  const s = await loadSession(req);
  if (!s) return res.redirect('/admin/courses');
  const minutes = util.clamp(util.int(req.body.minutes, 15), 0, 24 * 60);
  const code = att.genCode();
  await run('UPDATE class_sessions SET code = ?, code_active = 1, code_expires_at = ?, held_on = COALESCE(held_on, ?) WHERE id = ?',
    code, minutes ? new Date(Date.now() + minutes * 60000).toISOString() : null, util.today(), s.id);
  await log(req, 'attendance_open', `Class ${s.class_no}`, s.course_id);
  req.flash('success', `Check-in for class ${s.class_no} is open. Share the code ${code} with the participants.`);
  res.redirect(backTo(s));
});
router.post('/sessions/:sid/close', async (req, res) => {
  const s = await loadSession(req);
  if (!s) return res.redirect('/admin/courses');
  await run('UPDATE class_sessions SET code_active = 0 WHERE id = ?', s.id);
  res.redirect(backTo(s));
});
async function decide(req, s, userId, status, source = null) {
  const note = util.str(req.body.note, 300) || null;
  if (source) {
    await run(`INSERT INTO attendance (session_id, user_id, status, source, decided_at, note) VALUES (?,?,?,?, now(), ?)
      ON CONFLICT (session_id, user_id) DO UPDATE SET status = EXCLUDED.status, decided_at = now(), note = EXCLUDED.note`, s.id, userId, status, source, note);
  } else {
    await run('UPDATE attendance SET status = ?, decided_at = now(), note = ? WHERE session_id = ? AND user_id = ?', status, note, s.id, userId);
  }
  await access.syncCompletion(userId, s.course_id);
}
router.post('/sessions/:sid/approve-all', async (req, res) => {
  const s = await loadSession(req);
  if (!s) return res.redirect('/admin/courses');
  const list = await all("SELECT user_id FROM attendance WHERE session_id = ? AND status = 'pending'", s.id);
  for (const r of list) await decide(req, s, r.user_id, 'approved');
  await log(req, 'attendance_approve_all', `Class ${s.class_no}: ${list.length}`, s.course_id);
  req.flash('success', `${list.length} check-ins approved for class ${s.class_no}.`);
  res.redirect(backTo(s));
});
router.post('/sessions/:sid/mark', async (req, res) => {
  const s = await loadSession(req);
  if (!s) return res.redirect('/admin/courses');
  const uid = util.int(req.body.user_id, 0);
  const status = { approve: 'approved', reject: 'rejected', present: 'approved', absent: 'rejected' }[req.body.action];
  const enrolled = await one('SELECT 1 AS x FROM enrollments WHERE user_id = ? AND course_id = ?', uid, s.course_id);
  if (!status || !enrolled) return res.redirect(backTo(s));
  const existing = await one('SELECT id FROM attendance WHERE session_id = ? AND user_id = ?', s.id, uid);
  await decide(req, s, uid, status, existing ? null : 'trainer');
  await log(req, 'attendance_' + status, `Class ${s.class_no}: user ${uid}`, s.course_id);
  res.redirect(req.body.back === 'grid' ? `/admin/courses/${s.course_id}/attendance#grid` : backTo(s));
});
router.get('/courses/:id/attendance.csv', async (req, res) => {
  const c = await loadCourse(req, res);
  if (!c) return;
  const sessions = await all('SELECT * FROM class_sessions WHERE course_id = ? ORDER BY class_no', c.id);
  const learners = await all("SELECT u.id, u.name, u.email FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? AND e.status IN ('active', 'completed') ORDER BY u.name", c.id);
  const recs = await all('SELECT a.user_id, a.session_id, a.status FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE s.course_id = ?', c.id);
  const m = new Map(recs.map((r) => [`${r.user_id}:${r.session_id}`, r.status]));
  const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return `"${x.replace(/"/g, '""')}"`; };
  const lines = [['Name', 'Email', ...sessions.map((s) => `Class ${s.class_no}`), 'Attended', 'Attendance %'].map(cell).join(',')];
  for (const l of learners) {
    const st = sessions.map((s) => ({ approved: 'P', pending: '?', rejected: 'A' }[m.get(`${l.id}:${s.id}`)] || ''));
    const sum = att.summary(c.total_classes, st.filter((x) => x === 'P').length);
    lines.push([l.name, l.email, ...st, sum.approved, sum.pct ?? ''].map(cell).join(','));
  }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="attendance-${c.slug}.csv"` }).send('﻿' + lines.join('\r\n'));
});

module.exports = router;
module.exports.parseBulk = parseBulk;
