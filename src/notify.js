'use strict';
/** Transactional emails. */
const { sendMail } = require('./mailer');
const { esc, money } = require('./util');

const base = () => (process.env.APP_URL || 'https://mahfuzacademy.site').replace(/\/+$/, '');
function layout(title, body) {
  return `<!doctype html><html><body style="margin:0;background:#fff7ef;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#10201F">
<table role="presentation" width="100%"><tr><td align="center"><table role="presentation" width="600" style="max-width:600px;width:100%;background:#fff;border-radius:18px;overflow:hidden">
<tr><td style="background:linear-gradient(120deg,#0E7C86,#7c3aed 55%,#ff4fa3);background-color:#0E7C86;padding:26px 30px;color:#fff">
<div style="font-size:13px;letter-spacing:2px;font-weight:bold">MAHFUZ<span style="color:#c8f03c">ACADEMY</span></div>
<div style="font-size:22px;font-weight:bold;margin-top:6px">${esc(title)}</div></td></tr>
<tr><td style="padding:26px 30px;font-size:15px;line-height:1.6">${body}</td></tr>
<tr><td style="background:#10201F;color:#B6C3B0;padding:16px 30px;font-size:12px">MahfuzAcademy · Learn AI, software &amp; leadership with MD Hasan Mahfuz · <a style="color:#c8f03c" href="${base()}">${base().replace(/^https?:\/\//, '')}</a></td></tr>
</table></td></tr></table></body></html>`;
}
const btn = (href, label) => `<p><a href="${esc(href)}" style="display:inline-block;background:#E8732A;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:bold">${esc(label)}</a></p>`;

async function welcome(user) {
  return sendMail({ to: user.email, subject: 'Welcome to MahfuzAcademy 🎉', html: layout('Welcome aboard!', `<p>Hi ${esc(user.name)},</p><p>Your MahfuzAcademy account is ready. Explore online, physical and blended programs on AI, software and leadership.</p>${btn(base() + '/courses', 'Browse courses')}`) });
}

async function enrolled(user, course) {
  return sendMail({ to: user.email, subject: `You're enrolled: ${course.title}`, html: layout('Enrollment confirmed', `<p>Hi ${esc(user.name)},</p><p>You are now enrolled in <b>${esc(course.title)}</b>.</p>${course.delivery_mode !== 'online' && course.venue ? `<p>📍 Venue: ${esc(course.venue)}</p>` : ''}${course.schedule_text ? `<p>🗓️ ${esc(course.schedule_text)}</p>` : ''}${btn(base() + '/learn/' + course.id, 'Start learning')}`) });
}

async function orderPaid(order) {
  const { one } = require('./db');
  const user = await one('SELECT name, email FROM users WHERE id = ?', order.user_id);
  if (!user) return null;
  const href = order.item_type === 'course' ? `${base()}/learn/${order.item_id}` : `${base()}/me/library`;
  return sendMail({ to: user.email, subject: `Payment received – ${order.title}`, html: layout('Payment received ✅', `<p>Hi ${esc(user.name)},</p><p>We received your payment of <b>${esc(money(order.amount))}</b> for <b>${esc(order.title)}</b>.</p><p>Transaction ID: <code>${esc(order.tran_id)}</code></p>${btn(href, order.item_type === 'course' ? 'Start learning' : 'Open my library')}`) });
}

async function graded(user, assignment, sub) {
  return sendMail({ to: user.email, subject: `Assignment marked: ${assignment.title}`, html: layout('Your assignment was marked', `<p>Hi ${esc(user.name)},</p><p><b>${esc(assignment.title)}</b>: ${sub.marks}/${assignment.max_marks}</p>${sub.feedback ? `<p style="background:#f0fdfa;border-radius:12px;padding:12px">${esc(sub.feedback)}</p>` : ''}${btn(base() + '/learn/' + assignment.course_id + '?item=a' + assignment.id, 'View feedback')}`) });
}

async function certificateIssued(user, course, cert) {
  return sendMail({ to: user.email, subject: `🎓 Your certificate – ${course.title}`, html: layout('Congratulations! Your certificate is ready', `<p>Hi ${esc(user.name)},</p><p>You have successfully completed <b>${esc(course.title)}</b>.</p><p>Certificate ID: <b>${esc(cert.uid)}</b><br>Verify: <a href="${base()}/verify/${esc(cert.uid)}">${base()}/verify/${esc(cert.uid)}</a></p>${btn(base() + '/me/certificates', 'Download certificate')}`) });
}

async function passwordReset(user, link) {
  return sendMail({ to: user.email, subject: 'Reset your MahfuzAcademy password', html: layout('Password reset', `<p>Hi ${esc(user.name)},</p><p>Use the button below within 1 hour to choose a new password. If you did not ask for this, ignore this email.</p>${btn(link, 'Choose a new password')}`) });
}

module.exports = { layout, welcome, enrolled, orderPaid, graded, certificateIssued, passwordReset };
