'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { one, run, insert, logActivity } = require('../src/db');
const { rateLimit, loginBlocked, requireUser } = require('../src/auth');
const util = require('../src/util');
const notify = require('../src/notify');

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', 10);

function startSession(req, user) {
  const csrf = util.randomToken(16);
  req.session.uid = user.id;
  req.session.uv = util.passwordVersion(user.password_hash);
  req.session.csrf = csrf; // rotate at login
  req.session.sk = util.randomToken(12);
}

router.get('/register', (req, res) => {
  if (res.locals.user) return res.redirect('/me');
  res.render('register', { title: 'Create your account · MahfuzAcademy', form: {}, error: null });
});

router.post('/register', rateLimit({ max: 15 }), async (req, res) => {
  const form = { name: util.str(req.body.name, 100), email: util.str(req.body.email, 254).toLowerCase(), phone: util.str(req.body.phone, 20) };
  const pw = String(req.body.password || '');
  const phone = util.normPhone(form.phone);
  let error = null;
  if (form.name.length < 2) error = 'Please enter your full name.';
  else if (!util.isEmail(form.email)) error = 'Please enter a valid email address.';
  else if (phone === null) error = 'Mobile number should look like 01XXXXXXXXX (or leave it empty).';
  else if (pw.length < 8 || pw.length > 128) error = 'Password must be 8–128 characters.';
  else if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) error = 'Password needs at least one letter and one number.';
  else if (req.body.agree !== 'on') error = 'Please accept the terms and the academic integrity policy.';
  else if (await one('SELECT 1 AS x FROM users WHERE email = ?', form.email)) error = 'An account with this email already exists. Please log in.';
  if (error) return res.status(400).render('register', { title: 'Create your account', form, error });
  const hash = await bcrypt.hash(pw, 11);
  const id = await insert('INSERT INTO users (name, email, phone, password_hash) VALUES (?,?,?,?)', form.name, form.email, phone || null, hash);
  const user = { id, name: form.name, email: form.email, password_hash: hash };
  await logActivity({ actorType: 'user', actorId: id, actorLabel: form.email, action: 'register', ip: req.ip });
  notify.welcome(user).catch(() => {});
  const back = req.session.returnTo;
  req.session.returnTo = null;
  startSession(req, user);
  req.flash('success', `Welcome, ${form.name}! Your account is ready.`);
  res.redirect(util.safeRedirect(back, '/me'));
});

router.get('/login', (req, res) => {
  if (res.locals.user) return res.redirect('/me');
  res.render('login', { title: 'Log in · MahfuzAcademy', email: '', error: null });
});

router.post('/login', rateLimit({ max: 30 }), async (req, res) => {
  const email = util.str(req.body.email, 254).toLowerCase();
  const pw = String(req.body.password || '');
  const blocked = await loginBlocked('login_failed', email, req.ip);
  if (blocked) return res.status(429).render('login', { title: 'Log in', email, error: blocked });
  const u = await one('SELECT * FROM users WHERE email = ?', email);
  const ok = await bcrypt.compare(pw, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) {
    await logActivity({ actorType: 'user', actorLabel: email, action: 'login_failed', ip: req.ip });
    return res.status(401).render('login', { title: 'Log in', email, error: 'Email or password is incorrect.' });
  }
  if (u.status !== 'active') return res.status(403).render('login', { title: 'Log in', email, error: 'This account is suspended. Please contact support.' });
  await run('UPDATE users SET last_login_at = now() WHERE id = ?', u.id);
  await logActivity({ actorType: 'user', actorId: u.id, actorLabel: u.email, action: 'login', ip: req.ip });
  const back = req.session.returnTo;
  req.session.returnTo = null;
  startSession(req, u);
  res.redirect(util.safeRedirect(back, '/me'));
});

router.post('/logout', (req, res) => {
  req.session = null;
  res.redirect('/');
});

router.get('/forgot', (req, res) => res.render('forgot', { title: 'Forgot password', sent: false }));
router.post('/forgot', rateLimit({ max: 8 }), async (req, res) => {
  const email = util.str(req.body.email, 254).toLowerCase();
  const u = util.isEmail(email) ? await one('SELECT * FROM users WHERE email = ?', email) : null;
  if (u) {
    const token = util.randomToken(32);
    const hash = require('node:crypto').createHash('sha256').update(token).digest('hex');
    await run('UPDATE users SET reset_token = ?, reset_expires = ? WHERE id = ?', hash, Date.now() + 3600 * 1000, u.id);
    await notify.passwordReset(u, `${util.baseUrl(req)}/reset/${token}`);
  }
  res.render('forgot', { title: 'Forgot password', sent: true }); // same answer whether or not the email exists
});

async function userByResetToken(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token))) return null;
  const hash = require('node:crypto').createHash('sha256').update(String(token)).digest('hex');
  const u = await one('SELECT * FROM users WHERE reset_token = ?', hash);
  return u && Number(u.reset_expires) > Date.now() ? u : null;
}
router.get('/reset/:token', async (req, res) => {
  const u = await userByResetToken(req.params.token);
  res.render('reset', { title: 'Choose a new password', valid: Boolean(u), token: req.params.token, error: null });
});
router.post('/reset/:token', rateLimit({ max: 10 }), async (req, res) => {
  const u = await userByResetToken(req.params.token);
  if (!u) return res.render('reset', { title: 'Choose a new password', valid: false, token: '', error: null });
  const pw = String(req.body.password || '');
  if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return res.status(400).render('reset', { title: 'Choose a new password', valid: true, token: req.params.token, error: 'Password must be 8+ characters with a letter and a number.' });
  const hash = await bcrypt.hash(pw, 11);
  await run('UPDATE users SET password_hash = ?, reset_token = NULL, reset_expires = NULL WHERE id = ?', hash, u.id);
  await logActivity({ actorType: 'user', actorId: u.id, actorLabel: u.email, action: 'password_reset', ip: req.ip });
  startSession(req, { ...u, password_hash: hash });
  req.flash('success', 'Your password has been changed.');
  res.redirect('/me');
});

router.get('/me/profile', requireUser, (req, res) => res.render('student/profile', { title: 'My profile', error: null }));
router.post('/me/profile', requireUser, async (req, res) => {
  const name = util.str(req.body.name, 100);
  const phone = util.normPhone(req.body.phone);
  const u = await one('SELECT * FROM users WHERE id = ?', res.locals.user.id);
  const render = (error) => res.status(400).render('student/profile', { title: 'My profile', error });
  if (name.length < 2) return render('Please enter your full name.');
  if (phone === null) return render('Mobile number should look like 01XXXXXXXXX.');
  await run('UPDATE users SET name = ?, phone = ? WHERE id = ?', name, phone || null, u.id);
  if (req.body.new_password) {
    const pw = String(req.body.new_password);
    if (!(await bcrypt.compare(String(req.body.current_password || ''), u.password_hash))) return render('Your current password is incorrect.');
    if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return render('New password must be 8+ characters with a letter and a number.');
    const hash = await bcrypt.hash(pw, 11);
    await run('UPDATE users SET password_hash = ? WHERE id = ?', hash, u.id);
    startSession(req, { ...u, password_hash: hash }); // other devices are signed out
  }
  req.flash('success', 'Profile saved.');
  res.redirect('/me/profile');
});

module.exports = router;
