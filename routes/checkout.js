'use strict';
const express = require('express');
const { one, run, insert, logActivity } = require('../src/db');
const { requireUser, rateLimit } = require('../src/auth');
const pricing = require('../src/pricing');
const pay = require('../src/payments');
const access = require('../src/access');
const catalog = require('../src/catalog');
const notify = require('../src/notify');
const util = require('../src/util');

const router = express.Router();

async function loadItem(type, id) {
  if (type === 'course') return one("SELECT id, title, slug, price, sale_price, status, seats, reg_open, access_days FROM courses WHERE id = ?", id);
  return one("SELECT id, title, slug, price, sale_price, status FROM products WHERE id = ?", id);
}

/** Creates (or reuses) a pending order for the user and item. */
async function pendingOrder(user, type, item) {
  const ex = await one("SELECT * FROM orders WHERE user_id = ? AND item_type = ? AND item_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", user.id, type, item.id);
  const list = pricing.effectivePrice(item);
  if (ex && ex.list_price === list && !ex.coupon_id) return ex;
  const tran = pay.newTranId();
  await insert('INSERT INTO orders (tran_id, user_id, item_type, item_id, title, list_price, amount, gateway) VALUES (?,?,?,?,?,?,?,?)', tran, user.id, type, item.id, item.title, list, list, 'pending');
  return one('SELECT * FROM orders WHERE tran_id = ?', tran);
}

router.post('/enroll/:id', requireUser, rateLimit({ max: 40 }), async (req, res) => {
  const course = await loadItem('course', Number(req.params.id));
  if (!course || course.status !== 'published') return res.redirect('/courses');
  const user = res.locals.user;
  const e = await access.enrollmentFor(user.id, course.id);
  if (e && e.status === 'active') return res.redirect(`/learn/${course.id}`);
  if (!course.reg_open) { req.flash('error', 'Registration for this course is closed.'); return res.redirect(`/courses/${course.slug}`); }
  const left = await catalog.seatsLeft(course);
  if (left !== null && left <= 0) { req.flash('error', 'Sorry, this batch is full.'); return res.redirect(`/courses/${course.slug}`); }
  if (pricing.effectivePrice(course) === 0) {
    await run(`INSERT INTO enrollments (user_id, course_id, status, source, expires_at) VALUES (?,?, 'active', 'free', ?)
      ON CONFLICT (user_id, course_id) DO UPDATE SET status = 'active', expires_at = EXCLUDED.expires_at`, user.id, course.id, access.expiryFor(course, util.today()));
    await logActivity({ actorType: 'user', actorId: user.id, actorLabel: user.email, action: 'enroll', detail: `${course.title} (free)`, courseId: course.id, ip: req.ip });
    notify.enrolled(user, await one('SELECT * FROM courses WHERE id = ?', course.id)).catch(() => {});
    req.flash('success', `You're enrolled in “${course.title}”. Happy learning!`);
    return res.redirect(`/learn/${course.id}`);
  }
  const o = await pendingOrder(user, 'course', course);
  res.redirect(`/checkout/${o.tran_id}`);
});

router.post('/buy/:id', requireUser, rateLimit({ max: 40 }), async (req, res) => {
  const p = await loadItem('product', Number(req.params.id));
  if (!p || p.status !== 'published') return res.redirect('/store');
  const user = res.locals.user;
  if (await one('SELECT 1 AS x FROM library WHERE user_id = ? AND product_id = ?', user.id, p.id)) return res.redirect(`/read/${p.id}`);
  if (pricing.effectivePrice(p) === 0) {
    await run('INSERT INTO library (user_id, product_id) VALUES (?,?) ON CONFLICT DO NOTHING', user.id, p.id);
    req.flash('success', `“${p.title}” was added to your library.`);
    return res.redirect('/me/library');
  }
  const o = await pendingOrder(user, 'product', p);
  res.redirect(`/checkout/${o.tran_id}`);
});

async function myOrder(req, res) {
  const o = await one('SELECT * FROM orders WHERE tran_id = ? AND user_id = ?', String(req.params.tran), res.locals.user.id);
  if (!o) { res.status(404).render('error', { title: 'Order not found', message: 'This order does not exist.' }); return null; }
  return o;
}

router.get('/checkout/:tran', requireUser, async (req, res) => {
  const o = await myOrder(req, res);
  if (!o) return;
  if (o.status === 'paid') return res.redirect(o.item_type === 'course' ? `/learn/${o.item_id}` : `/read/${o.item_id}`);
  const item = await loadItem(o.item_type, o.item_id);
  const coupon = o.coupon_id ? await one('SELECT code FROM coupons WHERE id = ?', o.coupon_id) : null;
  res.render('checkout', { title: 'Checkout · MahfuzAcademy', o, item, coupon, sslcz: pay.sslczConfigured(), mock: pay.mockEnabled() });
});

router.post('/checkout/:tran/coupon', requireUser, rateLimit({ max: 30 }), async (req, res) => {
  const o = await myOrder(req, res);
  if (!o) return;
  if (o.status !== 'pending') return res.redirect(`/checkout/${o.tran_id}`);
  const code = pricing.normCode(req.body.code);
  const c = code ? await one('SELECT * FROM coupons WHERE code = ?', code) : null;
  const r = pricing.applyCoupon(c, { type: o.item_type, id: o.item_id, price: o.list_price }, util.today());
  if (!r.ok) { req.flash('error', r.error); return res.redirect(`/checkout/${o.tran_id}`); }
  await run('UPDATE orders SET coupon_id = ?, discount = ?, amount = ? WHERE id = ?', c.id, r.discount, r.amount, o.id);
  req.flash('success', `Coupon ${c.code} applied: you save ${util.money(r.discount)}.`);
  res.redirect(`/checkout/${o.tran_id}`);
});

router.post('/checkout/:tran/pay', requireUser, rateLimit({ max: 30 }), async (req, res) => {
  const o = await myOrder(req, res);
  if (!o) return;
  if (o.status !== 'pending') return res.redirect(`/me/orders`);
  const item = await loadItem(o.item_type, o.item_id);
  if (!item || item.status !== 'published') { req.flash('error', 'This item is no longer available.'); return res.redirect('/me/orders'); }
  if (o.item_type === 'course') {
    const left = await catalog.seatsLeft(item);
    if (left !== null && left <= 0) { req.flash('error', 'Sorry, this batch is full.'); return res.redirect(`/courses/${item.slug}`); }
  }
  const method = String(req.body.method || '');
  if (o.amount === 0) {
    await run("UPDATE orders SET gateway = 'coupon' WHERE id = ?", o.id);
    await pay.fulfillOrder(o.id, { ref: 'COUPON' });
    req.flash('success', 'Done! Your coupon covered the full price.');
    return res.redirect(o.item_type === 'course' ? `/learn/${o.item_id}` : '/me/library');
  }
  if (method === 'sslcommerz') {
    if (pay.sslczConfigured()) {
      await run("UPDATE orders SET gateway = 'sslcommerz' WHERE id = ?", o.id);
      const r = await pay.sslczInit(o, res.locals.user, util.baseUrl(req));
      if (r.url) return res.redirect(303, r.url);
      req.flash('error', r.error);
      return res.redirect(`/checkout/${o.tran_id}`);
    }
    if (pay.mockEnabled()) {
      await run("UPDATE orders SET gateway = 'mock' WHERE id = ?", o.id);
      return res.redirect(303, `/pay/mock/${o.tran_id}`);
    }
    req.flash('error', 'Online payment is not configured yet. Please use bKash / Nagad.');
    return res.redirect(`/checkout/${o.tran_id}`);
  }
  if (method === 'bkash' || method === 'nagad') {
    const trx = pay.cleanTrx(req.body.trx);
    const sender = util.normPhone(req.body.sender);
    if (!trx || !sender) { req.flash('error', 'Please enter the transaction ID and the mobile number you paid from.'); return res.redirect(`/checkout/${o.tran_id}`); }
    if (await one("SELECT 1 AS x FROM orders WHERE manual_trx = ? AND id <> ?", trx, o.id)) { req.flash('error', 'This transaction ID was already used.'); return res.redirect(`/checkout/${o.tran_id}`); }
    await run("UPDATE orders SET gateway = ?, status = 'review', manual_trx = ?, manual_sender = ? WHERE id = ?", `${method}_manual`, trx, sender, o.id);
    if (o.item_type === 'course') {
      await run(`INSERT INTO enrollments (user_id, course_id, status, source, order_id) VALUES (?,?, 'pending', 'paid', ?) ON CONFLICT (user_id, course_id) DO NOTHING`, o.user_id, o.item_id, o.id);
    }
    await logActivity({ actorType: 'user', actorId: o.user_id, actorLabel: res.locals.user.email, action: 'manual_payment', detail: `${o.tran_id} ${method} ${trx} ৳${o.amount}`, ip: req.ip });
    req.flash('success', 'Thanks! We will verify your payment shortly (usually within a few hours) and unlock your access.');
    return res.redirect('/me/orders');
  }
  req.flash('error', 'Please choose a payment method.');
  res.redirect(`/checkout/${o.tran_id}`);
});

// ---- SSLCommerz callbacks (verified with the Order Validation API, idempotent) ----------------------
async function handleGateway(req) {
  const tran = String((req.body && req.body.tran_id) || '');
  const o = /^MA[A-Z0-9]{6,40}$/.test(tran) ? await one('SELECT * FROM orders WHERE tran_id = ?', tran) : null;
  if (!o) return { order: null, ok: false };
  if (o.status === 'paid') return { order: o, ok: true };
  const v = await pay.sslczValidate(req.body.val_id);
  const chk = pay.checkValidation(v, o);
  if (!chk.ok) {
    await logActivity({ actorType: 'system', action: 'payment_invalid', detail: `${tran}: ${chk.error}`, ip: req.ip });
    return { order: o, ok: false, error: chk.error };
  }
  await pay.fulfillOrder(o.id, { ref: chk.ref });
  return { order: o, ok: true };
}

router.post('/pay/sslcommerz/success', async (req, res) => {
  const r = await handleGateway(req);
  res.render('pay-result', { title: 'Payment', ok: r.ok, order: r.order, error: r.error });
});
router.post('/pay/sslcommerz/ipn', async (req, res) => {
  const r = await handleGateway(req);
  res.status(r.order ? 200 : 404).json({ ok: r.ok });
});
router.post(['/pay/sslcommerz/fail', '/pay/sslcommerz/cancel'], async (req, res) => {
  const result = req.path.endsWith('cancel') ? 'cancel' : 'fail';
  const tran = String((req.body && req.body.tran_id) || '');
  const o = /^MA[A-Z0-9]{6,40}$/.test(tran) ? await one('SELECT * FROM orders WHERE tran_id = ?', tran) : null;
  if (o && o.status === 'pending') await logActivity({ actorType: 'system', action: 'payment_' + result, detail: tran, ip: req.ip });
  res.render('pay-result', { title: 'Payment', ok: false, order: o, error: result === 'cancel' ? 'You cancelled the payment.' : 'The payment did not go through.' });
});

// ---- development-only payment simulator ------------------------------------------------------------
router.get('/pay/mock/:tran', requireUser, async (req, res, next) => {
  if (!pay.mockEnabled()) return next();
  const o = await myOrder(req, res);
  if (!o) return;
  res.render('pay-mock', { title: 'Test payment', o });
});
router.post('/pay/mock/:tran', requireUser, async (req, res, next) => {
  if (!pay.mockEnabled()) return next();
  const o = await myOrder(req, res);
  if (!o) return;
  if (req.body.result === 'success') {
    await pay.fulfillOrder(o.id, { ref: 'MOCK-' + util.randomToken(4) });
    req.flash('success', 'Test payment successful.');
    return res.redirect(o.item_type === 'course' ? `/learn/${o.item_id}` : '/me/library');
  }
  req.flash('error', 'Test payment failed.');
  res.redirect(`/checkout/${o.tran_id}`);
});

module.exports = router;
