'use strict';
/** Contact page (email enquiries) and the support chatbot endpoint. */
const express = require('express');
const { one, all, insert, logActivity } = require('../src/db');
const { rateLimit } = require('../src/auth');
const { sendMail } = require('../src/mailer');
const notify = require('../src/notify');
const chatbot = require('../src/chatbot');
const util = require('../src/util');

const router = express.Router();
const TOPICS = ['General', 'Course enquiry', 'Corporate training', 'Payment', 'Technical support'];
const coursesList = () => all("SELECT id, title, slug FROM courses WHERE status = 'published' ORDER BY featured DESC, id DESC LIMIT 100");

router.get('/contact', async (req, res) => {
  const courses = await coursesList();
  const pre = req.query.course ? courses.find((c) => c.slug === String(req.query.course)) : null;
  const u = res.locals.user;
  res.render('contact', { title: 'Contact MahfuzAcademy – AI Training Enquiries, WhatsApp 01847347832', metaDesc: 'Contact MahfuzAcademy, AI training center in Dhaka, Bangladesh: WhatsApp or call +880 1847 347 832, or send an enquiry about AI courses and corporate AI training.',
    topics: TOPICS, courses, sent: false, errors: [],
    form: { name: u ? u.name : '', email: u ? u.email : '', phone: u ? u.phone || '' : '', topic: pre ? 'Course enquiry' : req.query.topic === 'corporate' ? 'Corporate training' : 'General', course_id: pre ? pre.id : '', message: '' } });
});

router.post('/contact', rateLimit({ windowMs: 10 * 60 * 1000, max: 5 }), async (req, res) => {
  const b = req.body || {};
  const form = { name: util.str(b.name, 100), email: util.str(b.email, 160).toLowerCase(), phone: util.str(b.phone, 30), topic: TOPICS.includes(b.topic) ? b.topic : 'General', course_id: Number(b.course_id) || '', message: util.str(b.message, 3000) };
  const courses = await coursesList();
  // Honeypot: bots fill the hidden "website" field. Pretend success, store nothing.
  if (b.website) return res.render('contact', { title: 'Contact us · MahfuzAcademy', topics: TOPICS, courses, sent: true, errors: [], form });
  const errors = [];
  if (form.name.length < 2) errors.push('Please enter your name.');
  if (!util.isEmail(form.email)) errors.push('Please enter a valid email address.');
  if (form.phone && !util.normPhone(form.phone)) errors.push('Please enter a valid Bangladeshi mobile number (01XXXXXXXXX) or leave it empty.');
  if (form.message.length < 5) errors.push('Please write your message.');
  if (errors.length) return res.status(400).render('contact', { title: 'Contact us · MahfuzAcademy', topics: TOPICS, courses, sent: false, errors, form });

  const course = form.course_id ? courses.find((c) => c.id === form.course_id) : null;
  const phone = form.phone ? util.normPhone(form.phone) : null;
  const id = await insert('INSERT INTO enquiries (name, email, phone, topic, course_id, message, user_id, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    form.name, form.email, phone, form.topic, course ? course.id : null, form.message, res.locals.user ? res.locals.user.id : null, req.ip);
  await logActivity({ actorType: res.locals.user ? 'user' : 'guest', actorId: res.locals.user ? res.locals.user.id : null, action: 'enquiry', detail: `#${id} ${form.topic}`, ip: req.ip }).catch(() => {});

  const site = res.locals.site || {};
  const esc = util.esc;
  const base = util.baseUrl(req);
  const wa = phone ? util.waLink(phone, `Hi ${form.name}, thanks for contacting MahfuzAcademy.`) : '';
  const rows = [['Name', form.name], ['Email', form.email], ['Phone', phone || '—'], ['Topic', form.topic], ['Course', course ? course.title : '—']]
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#64748b">${k}</td><td><b>${esc(v)}</b></td></tr>`).join('');
  const to = site.contact_email || process.env.ADMIN_EMAIL;
  if (to) {
    sendMail({ to, replyTo: form.email, subject: `New enquiry: ${form.topic} — ${form.name}`,
      html: notify.layout('New website enquiry', `<table>${rows}</table><p style="white-space:pre-wrap;background:#f0fdfa;border-radius:12px;padding:12px">${esc(form.message)}</p><p>Reply to this email to answer ${esc(form.name)} directly${wa ? `, or <a href="${esc(wa)}">message on WhatsApp</a>` : ''}.</p><p><a href="${base}/admin/enquiries">Open enquiries</a></p>`) }).catch(() => {});
  }
  const waUs = util.waLink(site.whatsapp_number || site.contact_phone, 'Hi MahfuzAcademy, I sent an enquiry on the website.');
  sendMail({ to: form.email, subject: 'We received your message — MahfuzAcademy',
    html: notify.layout('Thanks for contacting us', `<p>Hi ${esc(form.name)},</p><p>We received your message about <b>${esc(course ? course.title : form.topic)}</b> and will reply within one working day.</p><p style="white-space:pre-wrap;background:#f8fafc;border-radius:12px;padding:12px;color:#475569">${esc(form.message)}</p>${waUs ? `<p>Need a faster answer? <a href="${esc(waUs)}">Message us on WhatsApp</a>${site.contact_phone ? ` or call ${esc(site.contact_phone)}` : ''}.</p>` : ''}`) }).catch(() => {});

  res.render('contact', { title: 'Contact us · MahfuzAcademy', topics: TOPICS, courses, sent: true, errors: [], form });
});

router.post('/chat/ask', rateLimit({ windowMs: 10 * 60 * 1000, max: 40 }), async (req, res) => {
  const q = util.str((req.body || {}).q, 500);
  if (!q) return res.json({ text: 'Please type a question.', links: [], suggestions: chatbot.SUGGEST });
  try {
    const a = await chatbot.answer(q, res.locals.site || {});
    if (!a.answered) logActivity({ actorType: res.locals.user ? 'user' : 'guest', actorId: res.locals.user ? res.locals.user.id : null, action: 'chat_unanswered', detail: q.slice(0, 200), ip: req.ip }).catch(() => {});
    res.json(a);
  } catch (e) {
    res.status(500).json({ text: 'Sorry, something went wrong. Please message us on WhatsApp or use the contact form.', links: [{ text: 'Contact us', url: '/contact' }], suggestions: [] });
  }
});

module.exports = router;
