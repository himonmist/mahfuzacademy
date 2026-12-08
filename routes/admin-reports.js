'use strict';
/** Admin: course reports (TD-10 Training Calendar with synopsis, TD-11 Lesson Plans) with settings and Excel downloads. */
const express = require('express');
const { one, run, logActivity } = require('../src/db');
const reports = require('../src/reports');
const util = require('../src/util');
const dayEval = require('../src/day-evaluation');

const router = express.Router();
const KINDS = { calendar: 'TD-10-Training-Calendar', 'lesson-plan': 'TD-11-Lesson-Plan' };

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
  const day = req.params.kind === 'lesson-plan' ? Math.max(0, Math.min(999, Number(req.query.day) || 0)) : 0;
  const buf = await reports.workbook(c.id, req.params.kind, { day });
  const name = `${util.slugify(c.title, 'course').slice(0, 50)}-${KINDS[req.params.kind]}${day ? `-Day-${day}` : ''}-${util.today()}.xlsx`;
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.send(buf);
});

// ---------- Day-by-day participant evaluation and leaderboard ----------
/** Day to show: ?day=N, else the latest day that has started, else Day 1. */
function pickDay(ev, q) {
  const n = Number(q);
  if (ev.days.some((d) => d.day === n)) return n;
  const started = ev.days.filter((d) => d.started);
  return (started[started.length - 1] || ev.days[0] || { day: 1 }).day;
}

router.get('/courses/:id/evaluation', async (req, res) => {
  const ev = await dayEval.load(Number(req.params.id));
  if (!ev) return res.redirect('/admin/courses');
  const day = pickDay(ev, req.query.day);
  const view = req.query.view === 'leaderboard' ? 'leaderboard' : 'day';
  const filter = ['done', 'remaining'].includes(req.query.filter) ? req.query.filter : 'all';
  const report = dayEval.dayReport(ev, day);
  const board = dayEval.leaderboard(ev, day);
  const dayCounts = new Map(ev.days.map((d) => [d.day, ev.rows.filter((r) => r.days.get(d.day).status === 'done').length]));
  res.render('admin/evaluation', { title: `Evaluation · ${ev.course.title}`, c: ev.course, ev, day, view, filter, report, board, dayCounts, band: dayEval.band });
});

router.get('/courses/:id/evaluation.xlsx', async (req, res, next) => {
  const ev = await dayEval.load(Number(req.params.id));
  if (!ev) return next();
  const day = pickDay(ev, req.query.day);
  const buf = await dayEval.workbook(ev, day);
  const name = `${util.slugify(ev.course.title, 'course').slice(0, 50)}-Evaluation-Day-${day}-${util.today()}.xlsx`;
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.send(buf);
});

module.exports = router;
