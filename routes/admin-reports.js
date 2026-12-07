'use strict';
/** Admin: course reports (Training Calendar + Synopsis) with settings and Excel downloads. */
const express = require('express');
const { one, run, logActivity } = require('../src/db');
const reports = require('../src/reports');
const util = require('../src/util');

const router = express.Router();
const KINDS = { calendar: 'Training-Calendar', synopsis: 'Training-Calendar-Synopsis', both: 'Training-Calendar-and-Synopsis' };

router.get('/courses/:id/reports', async (req, res) => {
  const d = await reports.data(Number(req.params.id));
  if (!d) return res.redirect('/admin/courses');
  let saved = {}; try { saved = JSON.parse(d.course.report_meta || '{}') || {}; } catch (e) { saved = {}; }
  res.render('admin/reports', { title: `Reports · ${d.course.title}`, c: d.course, d, saved, auto: await reports.data(d.course.id, { ignoreSaved: true }), defaults: { method: reports.DEFAULT_METHOD, tools: reports.DEFAULT_TOOLS } });
});

router.post('/courses/:id/reports', async (req, res) => {
  const c = await one('SELECT id, title, report_meta FROM courses WHERE id = ?', Number(req.params.id));
  if (!c) return res.redirect('/admin/courses');
  await run('UPDATE courses SET report_meta = ? WHERE id = ?', reports.metaFromBody(req.body || {}, c.report_meta), c.id);
  await logActivity({ actorType: 'admin', actorId: res.locals.admin.id, actorLabel: res.locals.admin.email, action: 'report_settings', detail: c.title, courseId: c.id, ip: req.ip });
  req.flash('success', 'Report details saved. Downloads now use them.');
  res.redirect(`/admin/courses/${c.id}/reports`);
});

router.get('/courses/:id/reports/:kind.xlsx', async (req, res, next) => {
  if (!KINDS[req.params.kind]) return next();
  const c = await one('SELECT id, title FROM courses WHERE id = ?', Number(req.params.id));
  if (!c) return next();
  const buf = await reports.workbook(c.id, req.params.kind);
  const name = `${util.slugify(c.title, 'course').slice(0, 50)}-${KINDS[req.params.kind]}-${util.today()}.xlsx`;
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.send(buf);
});

module.exports = router;
