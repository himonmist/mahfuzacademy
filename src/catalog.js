'use strict';
/** Catalogue queries shared by pages. */
const { one, all } = require('./db');

const COURSE_CARD = `SELECT c.id, c.title, c.slug, c.subtitle, c.thumbnail, c.price, c.sale_price, c.level, c.delivery_mode, c.start_date, c.end_date,
  c.duration_text, c.featured, c.seats, c.venue, c.instructor_name, cat.name AS category, cat.color AS cat_color, cat.icon AS cat_icon, cat.slug AS cat_slug,
  (SELECT ROUND(AVG(rating)::numeric, 1) FROM reviews r WHERE r.course_id = c.id AND r.status = 'visible') AS rating,
  (SELECT COUNT(*) FROM reviews r WHERE r.course_id = c.id AND r.status = 'visible') AS reviews,
  (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id AND e.status = 'active') AS learners
  FROM courses c LEFT JOIN categories cat ON cat.id = c.category_id`;

async function listCourses({ q, cat, mode, price, level, sort, featured, limit = 60 } = {}) {
  const where = ["c.status = 'published'"];
  const p = [];
  if (q) { where.push('(c.title ILIKE ? OR c.subtitle ILIKE ? OR c.description ILIKE ?)'); const s = `%${String(q).slice(0, 60).replace(/[%_\\]/g, (m) => '\\' + m)}%`; p.push(s, s, s); }
  if (cat) { where.push('cat.slug = ?'); p.push(cat); }
  if (['online', 'physical', 'hybrid'].includes(mode)) { where.push('c.delivery_mode = ?'); p.push(mode); }
  if (price === 'free') where.push('c.price = 0');
  if (price === 'paid') where.push('c.price > 0');
  if (['Beginner', 'Intermediate', 'Advanced', 'All levels'].includes(level)) { where.push('c.level = ?'); p.push(level); }
  if (featured) where.push('c.featured = 1');
  const order = { new: 'c.id DESC', price_low: 'COALESCE(c.sale_price, c.price) ASC', price_high: 'COALESCE(c.sale_price, c.price) DESC', popular: 'learners DESC, c.id DESC', rating: 'rating DESC NULLS LAST, c.id DESC' }[sort] || 'c.featured DESC, c.id DESC';
  return all(`${COURSE_CARD} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${Number(limit) || 60}`, ...p);
}

async function courseBySlug(slug) {
  const c = await one('SELECT * FROM courses WHERE slug = ?', slug);
  if (!c) return null;
  return { ...c, ...(await one(`${COURSE_CARD} WHERE c.id = ?`, c.id)) };
}

async function seatsLeft(course) {
  if (!course.seats) return null;
  const n = (await one("SELECT COUNT(*) AS n FROM enrollments WHERE course_id = ? AND status = 'active'", course.id)).n;
  return Math.max(0, course.seats - n);
}

async function categories() {
  return all(`SELECT cat.*, (SELECT COUNT(*) FROM courses c WHERE c.category_id = cat.id AND c.status = 'published') AS n FROM categories cat ORDER BY position, name`);
}

async function products({ kind, limit = 60 } = {}) {
  const p = [];
  let w = "status = 'published'";
  if (kind) { w += ' AND kind = ?'; p.push(kind); }
  return all(`SELECT id, title, slug, kind, author, cover, price, sale_price, pages, description FROM products WHERE ${w} ORDER BY id DESC LIMIT ${Number(limit) || 60}`, ...p);
}

module.exports = { listCourses, courseBySlug, seatsLeft, categories, products };
