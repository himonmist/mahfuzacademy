'use strict';
const nodemailer = require('nodemailer');

let transporter = null;
const smtpConfigured = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
function getTransporter() {
  if (!smtpConfigured()) return null;
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 465);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: { user: process.env.SMTP_USER.trim(), pass: String(process.env.SMTP_PASS).replace(/\s+/g, '') },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
    });
  }
  return transporter;
}

/** Sends (or without SMTP only logs to Admin → Emails) an email. */
async function sendMail({ to, subject, html, attachments, replyTo }) {
  const { run } = require('./db');
  const t = getTransporter();
  let status = 'logged';
  let error = t ? null : 'SMTP not configured';
  if (t) {
    try {
      await t.sendMail({ from: process.env.MAIL_FROM || `MahfuzAcademy <${process.env.SMTP_USER}>`, to, subject, html, attachments, ...(replyTo ? { replyTo } : {}) });
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = e.message;
    }
  }
  await run('INSERT INTO emails (to_email, subject, html, status, error) VALUES (?,?,?,?,?)', to, subject, html, status, error);
  return { status, error };
}

module.exports = { sendMail, smtpConfigured };
