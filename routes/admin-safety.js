'use strict';
/** Admin: recycle bin for deleted learner records, and learner-data backup download. */
const express = require('express');
const { run, logActivity } = require('../src/db');
const safety = require('../src/safety');

const router = express.Router();
const log = (req, action, detail) => logActivity({ actorType: 'admin', actorId: res0(req).id, actorLabel: res0(req).email, action, detail, ip: req.ip });
const res0 = (req) => req.res.locals.admin || {};

router.get('/recycle-bin', async (req, res) => {
  const table = safety.LEARNER_TABLES.includes(req.query.table) ? req.query.table : '';
  const days = [7, 30, 90, 365, 3650].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
  const showRestored = req.query.restored === '1';
  const rows = await safety.list({ table, days, restored: showRestored });
  res.render('admin/recycle-bin', { title: 'Recycle bin & backups', rows, table, days, showRestored, tables: safety.LEARNER_TABLES, stats: await safety.stats() });
});

router.post('/recycle-bin/restore', async (req, res) => {
  const ids = [].concat(req.body.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000);
  if (!ids.length) { req.flash('error', 'Tick the records to restore.'); return res.redirect('/admin/recycle-bin'); }
  const r = await safety.restore(ids);
  await log(req, 'data_restore', `${r.restored} restored, ${r.skipped} skipped (archive ids ${ids.slice(0, 50).join(',')}${ids.length > 50 ? '…' : ''})`);
  req.flash('success', `Restored ${r.restored} record${r.restored === 1 ? '' : 's'}${r.skipped ? `; ${r.skipped} skipped (a newer record already exists, or its learner was deleted)` : ''}.`);
  res.redirect('/admin/recycle-bin');
});

router.get('/backup/learner-data.json', async (req, res) => {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="mahfuzacademy-learner-data-${stamp}.json"` });
  await safety.exportJson((s) => res.write(s));
  res.end();
  await run("INSERT INTO settings (key, value) VALUES ('last_backup_export', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", new Date().toISOString());
  await log(req, 'backup_export', 'learner data JSON');
});

module.exports = router;
