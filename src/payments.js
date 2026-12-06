'use strict';
/**
 * Payments for Bangladesh:
 *  - SSLCommerz hosted checkout (cards, bKash, Nagad, Rocket, Upay, internet banking).
 *    The browser is redirected to SSLCommerz; the result is ONLY trusted after the server re-checks it with
 *    the SSLCommerz Order Validation API (status, tran_id, amount and currency must match the order).
 *    IPN (server-to-server) is supported and processing is idempotent.
 *  - Manual mobile banking (bKash / Nagad "Send Money"): the learner submits the TrxID, an admin verifies it.
 *  - Free items / 100% coupons are fulfilled immediately.
 */
const util = require('./util');

const SANDBOX = () => process.env.SSLCZ_SANDBOX !== 'false';
const HOST = () => (SANDBOX() ? 'https://sandbox.sslcommerz.com' : 'https://securepay.sslcommerz.com');
const sslczConfigured = () => Boolean(process.env.SSLCZ_STORE_ID && process.env.SSLCZ_STORE_PASSWORD);
/** Development-only simulator (never in production, never when real credentials exist). */
const mockEnabled = () => process.env.NODE_ENV !== 'production' && !sslczConfigured() && process.env.PAYMENT_MOCK !== 'off';

function newTranId() {
  return `MA${Date.now().toString(36).toUpperCase()}${util.randomToken(4).toUpperCase()}`;
}

/** Checks an Order Validation API response against our order. */
function checkValidation(v, order) {
  if (!v || typeof v !== 'object') return { ok: false, error: 'No validation response.' };
  if (!['VALID', 'VALIDATED'].includes(String(v.status))) return { ok: false, error: `Payment status is ${v.status || 'unknown'}.` };
  if (String(v.tran_id) !== String(order.tran_id)) return { ok: false, error: 'Transaction ID mismatch.' };
  if (String(v.currency || '').toUpperCase() !== String(order.currency || 'BDT').toUpperCase()) return { ok: false, error: 'Currency mismatch.' };
  if (Math.abs(Number(v.amount) - Number(order.amount)) > 0.009) return { ok: false, error: 'Amount mismatch.' };
  if (v.risk_level !== undefined && String(v.risk_level) === '1') return { ok: false, error: 'Payment flagged as risky by the gateway; it will be reviewed.' };
  return { ok: true, ref: String(v.val_id || v.bank_tran_id || '') };
}

const cleanTrx = (s) => {
  const v = String(s || '').toUpperCase().replace(/\s+/g, '');
  return /^[A-Z0-9]{6,20}$/.test(v) ? v : null;
};

/** Starts an SSLCommerz session. Returns { url } or { error }. */
async function sslczInit(order, user, base, fetchImpl = fetch) {
  const body = new URLSearchParams({
    store_id: process.env.SSLCZ_STORE_ID,
    store_passwd: process.env.SSLCZ_STORE_PASSWORD,
    total_amount: String(order.amount),
    currency: order.currency || 'BDT',
    tran_id: order.tran_id,
    success_url: `${base}/pay/sslcommerz/success`,
    fail_url: `${base}/pay/sslcommerz/fail`,
    cancel_url: `${base}/pay/sslcommerz/cancel`,
    ipn_url: `${base}/pay/sslcommerz/ipn`,
    cus_name: user.name.slice(0, 50),
    cus_email: user.email,
    cus_phone: user.phone || '01700000000',
    cus_add1: 'Dhaka',
    cus_city: 'Dhaka',
    cus_country: 'Bangladesh',
    shipping_method: 'NO',
    num_of_item: '1',
    product_name: order.title.slice(0, 100),
    product_category: order.item_type === 'course' ? 'Education' : 'eBook',
    product_profile: 'non-physical-goods',
    value_a: String(order.id),
  });
  try {
    const r = await fetchImpl(`${HOST()}/gwprocess/v4/api.php`, { method: 'POST', body, signal: AbortSignal.timeout(20000) });
    const j = await r.json();
    if (j && j.status === 'SUCCESS' && /^https:\/\/[a-z0-9.-]*sslcommerz\.com\//.test(j.GatewayPageURL || '')) return { url: j.GatewayPageURL };
    return { error: (j && j.failedreason) || 'The payment gateway did not accept the request.' };
  } catch (e) {
    return { error: 'Could not reach the payment gateway. Please try again.' };
  }
}

/** Calls the SSLCommerz Order Validation API. */
async function sslczValidate(valId, fetchImpl = fetch) {
  if (!/^[\w-]{4,80}$/.test(String(valId || ''))) return null;
  const q = new URLSearchParams({ val_id: valId, store_id: process.env.SSLCZ_STORE_ID || '', store_passwd: process.env.SSLCZ_STORE_PASSWORD || '', format: 'json', v: '1' });
  try {
    const r = await fetchImpl(`${HOST()}/validator/api/validationserverAPI.php?${q}`, { signal: AbortSignal.timeout(20000) });
    return await r.json();
  } catch {
    return null;
  }
}

/**
 * Marks an order paid and grants access (enrolment or library), exactly once.
 * Returns { ok, already } or { error }.
 */
async function fulfillOrder(orderId, { ref = null, by = 'gateway' } = {}) {
  const { tx, logActivity } = require('./db');
  const access = require('./access');
  const r = await tx(async (t) => {
    const o = await t.one('SELECT * FROM orders WHERE id = ? FOR UPDATE', orderId);
    if (!o) return { error: 'Order not found.' };
    if (o.status === 'paid') return { ok: true, already: true, order: o };
    if (!['pending', 'review', 'failed'].includes(o.status)) return { error: `Order is ${o.status}.` };
    await t.run("UPDATE orders SET status = 'paid', paid_at = now(), gateway_ref = COALESCE(?, gateway_ref) WHERE id = ?", ref, o.id);
    if (o.coupon_id) await t.run('UPDATE coupons SET used = used + 1 WHERE id = ?', o.coupon_id);
    if (o.item_type === 'course') {
      const c = await t.one('SELECT access_days FROM courses WHERE id = ?', o.item_id);
      const exp = access.expiryFor(c || {}, util.today());
      await t.run(`INSERT INTO enrollments (user_id, course_id, status, source, order_id, expires_at) VALUES (?,?, 'active', ?, ?, ?)
        ON CONFLICT (user_id, course_id) DO UPDATE SET status = 'active', source = EXCLUDED.source, order_id = EXCLUDED.order_id, expires_at = EXCLUDED.expires_at`,
        o.user_id, o.item_id, o.amount > 0 ? 'paid' : 'coupon', o.id, exp);
    } else {
      await t.run('INSERT INTO library (user_id, product_id, order_id) VALUES (?,?,?) ON CONFLICT DO NOTHING', o.user_id, o.item_id, o.id);
    }
    return { ok: true, order: o };
  });
  if (r.ok && !r.already) {
    await logActivity({ actorType: by === 'admin' ? 'admin' : 'system', action: 'order_paid', detail: `${r.order.tran_id} ${r.order.title} ৳${r.order.amount} (${r.order.gateway}${ref ? ' ' + ref : ''})`, courseId: r.order.item_type === 'course' ? r.order.item_id : null });
    require('./notify').orderPaid(r.order).catch(() => {});
  }
  return r;
}

module.exports = { HOST, sslczConfigured, mockEnabled, newTranId, checkValidation, cleanTrx, sslczInit, sslczValidate, fulfillOrder };
