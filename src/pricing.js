'use strict';
/** Prices are whole BDT (Taka). */

function effectivePrice(x) {
  const p = Math.max(0, Number(x && x.price) || 0);
  const s = x && x.sale_price !== null && x.sale_price !== undefined && x.sale_price !== '' ? Number(x.sale_price) : null;
  return s !== null && Number.isFinite(s) && s >= 0 && s < p ? s : p;
}

const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);

/**
 * Applies a coupon to an item { type: 'course'|'product', id, price } on date `today` (YYYY-MM-DD).
 * Returns { ok, discount, amount } or { ok:false, error }.
 */
function applyCoupon(c, item, today) {
  if (!c || !c.active) return { ok: false, error: 'This coupon code is not valid.' };
  if (c.expires_at && String(c.expires_at) < today) return { ok: false, error: 'This coupon has expired.' };
  if (c.max_uses !== null && c.max_uses !== undefined && Number(c.used) >= Number(c.max_uses)) return { ok: false, error: 'This coupon has been fully used.' };
  if (c.applies_to === 'course' || c.applies_to === 'product') {
    if (item.type !== c.applies_to) return { ok: false, error: `This coupon only applies to ${c.applies_to === 'course' ? 'courses' : 'eBooks & materials'}.` };
    if (c.target_id && Number(c.target_id) !== Number(item.id)) return { ok: false, error: 'This coupon does not apply to this item.' };
  }
  const price = Math.max(0, Number(item.price) || 0);
  const pct = Math.max(0, Math.min(100, Number(c.pct_off) || 0));
  const discount = Math.min(price, Math.round((price * pct) / 100) + Math.max(0, Number(c.amount_off) || 0));
  return { ok: true, discount, amount: price - discount };
}

module.exports = { effectivePrice, applyCoupon, normCode };
