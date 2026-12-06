'use strict';
/** The admin from ADMIN_EMAIL / ADMIN_PASSWORD must be able to log in even if another admin was created first. */
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const db = require('../src/db');
const { start, stop, Client, adminLogin, app } = require('./helpers');

test.before(async () => {
  await db.ready();
  // simulate a first start that happened before the env vars were set
  await db.run("INSERT INTO admins (name, email, password_hash) VALUES ('Old', 'admin@mahfuzacademy.site', ?)", bcrypt.hashSync('random-old-pass', 4));
  await start();
});
test.after(() => stop());

test('env admin is created even when another admin already exists', async () => {
  const c = new Client();
  await adminLogin(c);
  assert.equal((await c.get('/admin')).status, 200);
});

test('ADMIN_RESET_PASSWORD=true resets the env admin password; otherwise it is kept', async () => {
  await db.run('UPDATE admins SET password_hash = ? WHERE email = ?', bcrypt.hashSync('changed-in-settings', 4), process.env.ADMIN_EMAIL);
  await app.boot();
  const c = new Client();
  await c.get('/admin/login');
  let r = await c.post('/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  assert.equal(r.status, 401, 'a restart does not overwrite a password changed in settings');
  process.env.ADMIN_RESET_PASSWORD = 'true';
  try { await app.boot(); } finally { delete process.env.ADMIN_RESET_PASSWORD; }
  r = await c.post('/admin/login', { email: process.env.ADMIN_EMAIL.toUpperCase(), password: process.env.ADMIN_PASSWORD });
  assert.equal(r.location, '/admin');
});
