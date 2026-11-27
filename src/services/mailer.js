const env = require('../config/env');

/*
 * The only module that knows how email is delivered. To switch provider (Resend, Brevo, SES...), add an entry
 * to `providers` that implements send({ to, subject, text, html }) and set MAIL_PROVIDER (and the zod enum in env.js).
 */
let transporter;

function smtpTransport() {
  if (!env.SMTP_USER || !env.SMTP_PASS) throw new Error('SMTP_USER and SMTP_PASS are not configured');
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
  }
  return transporter;
}

const providers = {
  async smtp({ to, subject, text, html }) {
    await smtpTransport().sendMail({
      from: env.MAIL_FROM || `Carrom Royale <${env.SMTP_USER}>`,
      to,
      subject,
      text,
      html
    });
  },
  // Local development only: prints the message instead of sending it.
  async console({ to, subject, text }) {
    console.log(`[mail:console] to=${to} subject="${subject}"\n${text}`);
  }
};

async function sendMail(message) {
  if (env.MAIL_PROVIDER === 'console' && (env.NODE_ENV === 'production' || process.env.VERCEL === '1')) {
    throw new Error('MAIL_PROVIDER=console is not allowed in production');
  }
  return providers[env.MAIL_PROVIDER](message);
}

function verificationEmail(code) {
  const minutes = env.OTP_TTL_MINUTES;
  const text = `Your Carrom Royale verification code is ${code}.\n\nIt expires in ${minutes} minutes. If you did not try to create an account, you can ignore this email.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;color:#10204a">
  <h2 style="margin:0 0 12px">Carrom Royale</h2>
  <p>Use this code to verify your email address:</p>
  <p style="font-size:34px;letter-spacing:8px;font-weight:700;margin:16px 0">${code}</p>
  <p>It expires in ${minutes} minutes.</p>
  <p style="color:#6a7490;font-size:13px">If you did not try to create an account, you can ignore this email.</p></div>`;
  return { subject: `Your Carrom Royale code: ${code}`, text, html };
}

function passwordResetEmail(code) {
  const minutes = env.OTP_TTL_MINUTES;
  const text = `Your Carrom Royale password reset code is ${code}.

It expires in ${minutes} minutes. If you did not ask to reset your password, ignore this email: your password has not changed.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;color:#10204a">
  <h2 style="margin:0 0 12px">Carrom Royale</h2>
  <p>Use this code to reset your password:</p>
  <p style="font-size:34px;letter-spacing:8px;font-weight:700;margin:16px 0">${code}</p>
  <p>It expires in ${minutes} minutes.</p>
  <p style="color:#6a7490;font-size:13px">If you did not ask to reset your password, ignore this email: your password has not changed.</p></div>`;
  return { subject: `Your Carrom Royale password reset code: ${code}`, text, html };
}

module.exports = { sendMail, verificationEmail, passwordResetEmail };
