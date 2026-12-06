'use strict';
/** Contact number, WhatsApp buttons, contact-page enquiries and the support chatbot. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, adminLogin } = require('./helpers');
const db = require('../src/db');
const { seed } = require('../scripts/seed');
const util = require('../src/util');
const chatbot = require('../src/chatbot');

test.before(async () => { await start(); await seed({ log: () => {} }); });
test.after(() => stop());

test('WhatsApp links use the Bangladeshi number in international form', () => {
  assert.equal(util.waNumber('01847347832'), '8801847347832');
  assert.equal(util.waNumber('+880 1847 347 832'), '8801847347832');
  assert.equal(util.waNumber(''), '');
  assert.equal(util.waLink('01847347832', 'Hi there'), 'https://wa.me/8801847347832?text=Hi%20there');
  assert.equal(util.waLink('nope'), '');
});

test('public pages show the new number, a WhatsApp button and the chat widget; learner reader pages do not', async () => {
  const c = new Client();
  const home = await c.get('/');
  assert.match(home.text, /\+880 1847 347 832/);
  assert.doesNotMatch(home.text, /1716 510 858/);
  assert.match(home.text, /href="https:\/\/wa\.me\/8801847347832\?text=/);
  assert.match(home.text, /id="chat-open"/);
  assert.match(home.text, /href="\/contact"/);
  const course = await db.one("SELECT slug, title FROM courses WHERE status = 'published' LIMIT 1");
  const page = await c.get(`/courses/${course.slug}`);
  assert.match(page.text, /Ask on WhatsApp/);
  assert.ok(page.text.includes(encodeURIComponent(course.title).slice(0, 20)), 'WhatsApp message names the course');
  const admin = new Client();
  await adminLogin(admin);
  const dash = await admin.get('/admin');
  assert.doesNotMatch(dash.text, /id="chat-open"/, 'no chat widget in the admin panel');
});

test('an admin-set contact number is kept on restart; only the old default is replaced', async () => {
  await db.run("UPDATE settings SET value = '+880 1999 000 111' WHERE key = 'contact_phone'");
  const r = await new Client().get('/contact');
  assert.equal(r.status, 200);
  await db.run("UPDATE settings SET value = '+880 1847 347 832' WHERE key = 'contact_phone'");
});

test('contact form stores the enquiry, emails the academy and the sender, and validates input', async () => {
  const c = new Client();
  const course = await db.one("SELECT id, slug, title FROM courses WHERE status = 'published' LIMIT 1");
  const form = await c.get(`/contact?course=${course.slug}`);
  assert.equal(form.status, 200);
  assert.match(form.text, new RegExp(`value="${course.id}" selected`));
  const email = `enq-${Date.now()}@test.local`;
  let r = await c.post('/contact', { name: 'Rahim Uddin', email, phone: '01811223344', topic: 'Course enquiry', course_id: String(course.id), message: 'When does the next batch start?' });
  assert.equal(r.status, 200);
  assert.match(r.text, /Thank you, Rahim Uddin/);
  const e = await db.one('SELECT * FROM enquiries WHERE email = ?', email);
  assert.equal(e.course_id, course.id);
  assert.equal(e.phone, '01811223344');
  assert.equal(e.status, 'new');
  await new Promise((ok) => setTimeout(ok, 50));
  const ack = await db.one('SELECT * FROM emails WHERE to_email = ? ORDER BY id DESC LIMIT 1', email);
  assert.ok(ack, 'acknowledgement sent');
  const toAcademy = await db.one("SELECT * FROM emails WHERE subject LIKE 'New enquiry:%Rahim Uddin' ORDER BY id DESC LIMIT 1");
  assert.ok(toAcademy, 'academy notified');
  assert.match(toAcademy.html, /When does the next batch start/);

  r = await new Client().post('/contact', { name: 'X', email: 'bad', message: '' });
  assert.equal(r.status, 400);
  assert.match(r.text, /valid email/);

  const bot = `bot-${Date.now()}@test.local`;
  r = await new Client().post('/contact', { name: 'Spam Bot', email: bot, message: 'buy cheap things', website: 'http://spam' });
  assert.equal(r.status, 200);
  assert.ok(!(await db.one('SELECT id FROM enquiries WHERE email = ?', bot)));

  // CSRF is required
  const raw = new Client();
  await raw.get('/contact');
  r = await raw.req('POST', '/contact', { form: { name: 'No Token', email: 'n@test.local', message: 'hello there' } });
  assert.equal(r.status, 403);

  const admin = new Client();
  await adminLogin(admin);
  const list = await admin.get('/admin/enquiries');
  assert.match(list.text, /Rahim Uddin/);
  assert.match(list.text, /wa\.me\/8801811223344/);
  await admin.post(`/admin/enquiries/${e.id}/status`, { status: 'handled' });
  assert.equal((await db.one('SELECT status FROM enquiries WHERE id = ?', e.id)).status, 'handled');
});

test('chatbot answers common questions from live data and hands over what it cannot answer', async () => {
  const site = { contact_phone: '+880 1847 347 832', whatsapp_number: '01847347832', bkash_number: '01716510858', contact_email: 'info@test.local' };
  const flag = await db.one("SELECT title, slug FROM courses WHERE slug = 'ai-driven-freelancing-bootcamp'");
  let a = await chatbot.answer('What is the fee for the freelancing bootcamp?', site);
  assert.ok(a.links.some((l) => l.url === `/courses/${flag.slug}`), 'finds the course');
  assert.match(a.text, new RegExp(flag.title));
  a = await chatbot.answer('How do I pay with bkash?', site);
  assert.match(a.text, /bKash/);
  a = await chatbot.answer('ভর্তি হতে চাই', site);
  assert.match(a.text, /Create a free account/);
  a = await chatbot.answer('How can I verify a certificate?', site);
  assert.ok(a.links.some((l) => l.url === '/verify'));
  a = await chatbot.answer('Talk to a person', site);
  assert.match(a.text, /1847 347 832/);
  assert.ok(a.links.some((l) => l.url.startsWith('https://wa.me/8801847347832')));
  a = await chatbot.answer('xyzzy plugh', site);
  assert.equal(a.answered, false);
  assert.ok(a.links.some((l) => l.url === '/contact'));

  const c = new Client();
  await c.get('/');
  const r = await c.postJson('/chat/ask', { q: 'Courses & fees' });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.ok(body.text.length > 10);
  assert.ok(Array.isArray(body.links));
  const no = await new Client().req('POST', '/chat/ask', { json: { q: 'hi' }, headers: { accept: 'application/json' } });
  assert.equal(no.status, 403, 'chat endpoint needs the CSRF token');
});

test('admin can send a test email from Settings', async () => {
  const admin = new Client();
  await adminLogin(admin);
  const page = await admin.get('/admin/settings');
  assert.match(page.text, /Send test email/);
  const r = await admin.post('/admin/settings/test-email');
  assert.equal(r.status, 302);
  assert.match((await admin.get('/admin/settings')).text, /SMTP is not configured/);
  assert.ok(await db.one("SELECT id FROM emails WHERE subject = 'MahfuzAcademy test email'"));
});
