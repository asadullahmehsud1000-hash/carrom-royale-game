const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('../models/User');
const PendingSignup = require('../models/PendingSignup');
const WalletTransaction = require('../models/WalletTransaction');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { registerHourly, registerDaily, loginIp, verifyIp, resendIp, DAY } = require('../middleware/rateLimits');
const { hit, peek, clear, decrement, secondsUntil } = require('../services/rateStore');
const { generateCode, hashCode, codeMatches } = require('../services/otp');
const { sendMail, verificationEmail } = require('../services/mailer');
const { abuseLog } = require('../services/abuseLog');
const { normalizeEmail, isDisposableDomain, maskEmail } = require('../utils/email');
const env = require('../config/env');

const OTP_MAX_ATTEMPTS = 5;            // wrong guesses allowed per code
const PENDING_LIFETIME_MS = 60 * 60 * 1000; // an unverified sign-up is deleted after an hour
const LOGIN_MAX_FAILURES = 5;          // per username, then locked for LOGIN_LOCK_MS
const LOGIN_LOCK_MS = 15 * 60 * 1000;
// A valid bcrypt hash of a throwaway string: compared when the username does not exist, so timing does not reveal it.
const DUMMY_HASH = '$2b$12$vnh7qHdg4ieGZf7DF/QPhexA/tfFNetf/GdaAwi5PLfblPG57.8Ee';

/* ---------- validation (all schemas are strict: unexpected fields are rejected) ---------- */
const usernameSchema = z.string().trim().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/);
const emailSchema = z.string().trim().toLowerCase().max(254).email('Enter a valid email address');
const codeSchema = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');
const newPasswordSchema = z.string().min(12, 'Use at least 12 characters')
  .max(100)
  .regex(/[a-z]/, 'Include a lowercase letter')
  .regex(/[A-Z]/, 'Include an uppercase letter')
  .regex(/[0-9]/, 'Include a number')
  .regex(/[^A-Za-z0-9]/, 'Include a symbol');

const registerSchema = z.object({ email: emailSchema, username: usernameSchema, password: newPasswordSchema }).strict();
const verifySchema = z.object({ email: emailSchema, code: codeSchema }).strict();
const resendSchema = z.object({ email: emailSchema }).strict();
const loginSchema = z.object({ username: usernameSchema, password: z.string().min(8).max(100) }).strict();

/* ---------- helpers ---------- */
function issueToken(user) {
  return jwt.sign({ sub: user.id }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

const publicUser = (user) => ({ id: user.id, username: user.username, coins: user.coins, avatar: user.avatar });

function tooSoon(res, seconds, message) {
  res.set('Retry-After', String(seconds));
  return res.status(429).json({ error: message, retryAfterSeconds: seconds });
}

/** What the client needs to show the code screen. Identical whether or not an email was really sent. */
function verificationStarted(email) {
  return {
    status: 'verification_required',
    email: maskEmail(email),
    expiresInSeconds: env.OTP_TTL_MINUTES * 60,
    resendAfterSeconds: env.EMAIL_RESEND_COOLDOWN_SECONDS
  };
}

/** Per-address and global daily caps, so a flood cannot burn the sending quota. Returns an error response spec or null. */
async function reserveEmailSend(email, emailNormalized) {
  const addr = await hit(`email:addr:${emailNormalized}`, DAY);
  if (addr.count > env.EMAIL_ADDRESS_DAILY_CAP) {
    abuseLog('email_address_cap', { mailbox: maskEmail(email) });
    return { status: 429, error: 'Too many codes were requested for this email today. Please try again tomorrow.', retryAfter: secondsUntil(addr.resetAt) };
  }
  const global = await hit(`email:global:${new Date().toISOString().slice(0, 10)}`, DAY);
  if (global.count > env.EMAIL_GLOBAL_DAILY_CAP) {
    await decrement(`email:addr:${emailNormalized}`);
    abuseLog('email_global_cap', { cap: env.EMAIL_GLOBAL_DAILY_CAP });
    return { status: 503, error: 'Verification emails are temporarily unavailable. Please try again later.', retryAfter: secondsUntil(global.resetAt) };
  }
  return null;
}

function capResponse(res, cap) {
  res.set('Retry-After', String(cap.retryAfter));
  return res.status(cap.status).json({ error: cap.error, retryAfterSeconds: cap.retryAfter });
}

/** Seconds left of the resend cooldown for a pending sign-up (0 when a new code may be sent). */
function cooldownLeft(pending) {
  return Math.max(0, Math.ceil((pending.lastSentAt.getTime() + env.EMAIL_RESEND_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000));
}

async function emailCode(email, code) {
  await sendMail({ to: email, ...verificationEmail(code) });
}

/* ---------- step 1: start sign-up (creates a PENDING record and emails a code, never an account) ---------- */
router.post('/register', registerHourly, registerDaily, validate(registerSchema), async (req, res, next) => {
  try {
    const { email, username, password } = req.body;
    const emailNormalized = normalizeEmail(email);

    if (isDisposableDomain(email)) {
      abuseLog('blocked_domain', { domain: email.split('@')[1], ip: req.ip });
      return res.status(400).json({
        error: 'Please use a permanent email address. Temporary email services are not accepted.',
        details: { fieldErrors: { email: ['Temporary email addresses are not accepted'] } }
      });
    }

    // Usernames are public in-game anyway, so telling the player that one is taken is needed for a usable sign-up form.
    if (await User.exists({ username: username.toLowerCase() })) return res.status(409).json({ error: 'Username is already taken' });

    // If this mailbox already has an account we answer exactly as for a new sign-up and send nothing, so emails are not revealed.
    if (await User.exists({ emailNormalized })) return res.json(verificationStarted(email));

    const existing = await PendingSignup.findOne({ emailNormalized });
    if (existing) {
      const wait = cooldownLeft(existing);
      if (wait > 0) return tooSoon(res, wait, `Please wait ${wait} seconds before requesting another code.`);
    }

    const cap = await reserveEmailSend(email, emailNormalized);
    if (cap) return capResponse(res, cap);

    const code = generateCode();
    const now = Date.now();
    await PendingSignup.findOneAndUpdate({ emailNormalized }, {
      $set: {
        email,
        username: username.toLowerCase(),
        passwordHash: await bcrypt.hash(password, 12),
        codeHash: hashCode(emailNormalized, code),
        codeExpiresAt: new Date(now + env.OTP_TTL_MINUTES * 60 * 1000),
        attempts: 0,
        lastSentAt: new Date(now),
        expiresAt: new Date(now + PENDING_LIFETIME_MS)
      },
      $setOnInsert: { createdAt: new Date(now) }
    }, { upsert: true });

    try {
      await emailCode(email, code);
    } catch (error) {
      console.error('Verification email failed:', { name: error.name, code: error.code, message: error.message, mailbox: maskEmail(email) });
      return res.status(503).json({ error: 'We could not send the verification email. Please try again in a few minutes.' });
    }
    res.json(verificationStarted(email));
  } catch (error) { next(error); }
});

/* ---------- step 2: confirm the code; only now is the account created ---------- */
router.post('/verify', verifyIp, validate(verifySchema), async (req, res, next) => {
  try {
    const { email, code } = req.body;
    const emailNormalized = normalizeEmail(email);
    const invalid = () => res.status(400).json({ error: 'That code is invalid or has expired.' });

    const pending = await PendingSignup.findOne({ emailNormalized }).select('+passwordHash +codeHash');
    if (!pending || pending.codeExpiresAt <= new Date()) return invalid();
    if (pending.attempts >= OTP_MAX_ATTEMPTS) {
      return res.status(400).json({ error: 'Too many wrong codes. Please request a new code.' });
    }

    if (!codeMatches(emailNormalized, code, pending.codeHash)) {
      const updated = await PendingSignup.findOneAndUpdate({ _id: pending._id }, { $inc: { attempts: 1 } }, { returnDocument: 'after' });
      abuseLog('otp_failed', { mailbox: maskEmail(pending.email), attempts: updated && updated.attempts, ip: req.ip });
      return invalid();
    }

    // Unique indexes on username and emailNormalized are the real guard: a code cannot create two accounts, even if two requests race.
    let user;
    try {
      user = await User.create({
        username: pending.username,
        email: pending.email,
        emailNormalized,
        emailVerified: true,
        passwordHash: pending.passwordHash
      });
    } catch (error) {
      if (error.code === 11000) {
        if (error.keyPattern && error.keyPattern.username) {
          return res.status(409).json({ error: 'That username was just taken. Please sign up again with a different username.' });
        }
        return res.status(409).json({ error: 'An account with this email already exists. Please log in.' });
      }
      throw error;
    }
    await WalletTransaction.create({ userId: user.id, kind: 'initial', amount: 5000, balanceAfter: 5000 });
    await PendingSignup.deleteOne({ _id: pending._id });
    res.status(201).json({ token: issueToken(user), user: publicUser(user) });
  } catch (error) { next(error); }
});

/* ---------- resend a code for a pending sign-up ---------- */
router.post('/resend', resendIp, validate(resendSchema), async (req, res, next) => {
  try {
    const { email } = req.body;
    const emailNormalized = normalizeEmail(email);
    const pending = await PendingSignup.findOne({ emailNormalized });
    // Same answer whether or not a sign-up is pending, so this cannot be used to probe mailboxes.
    if (!pending) return res.json(verificationStarted(email));

    const wait = cooldownLeft(pending);
    if (wait > 0) return tooSoon(res, wait, `Please wait ${wait} seconds before requesting another code.`);

    const cap = await reserveEmailSend(pending.email, emailNormalized);
    if (cap) return capResponse(res, cap);

    const code = generateCode();
    const now = Date.now();
    await PendingSignup.updateOne({ _id: pending._id }, {
      $set: {
        codeHash: hashCode(emailNormalized, code),
        codeExpiresAt: new Date(now + env.OTP_TTL_MINUTES * 60 * 1000),
        attempts: 0,
        lastSentAt: new Date(now),
        expiresAt: new Date(now + PENDING_LIFETIME_MS)
      }
    });
    try {
      await emailCode(pending.email, code);
    } catch (error) {
      console.error('Verification email failed:', { name: error.name, code: error.code, message: error.message, mailbox: maskEmail(pending.email) });
      return res.status(503).json({ error: 'We could not send the verification email. Please try again in a few minutes.' });
    }
    res.json(verificationStarted(pending.email));
  } catch (error) { next(error); }
});

/* ---------- login ---------- */
router.post('/login', loginIp, validate(loginSchema), async (req, res, next) => {
  try {
    const username = req.body.username.toLowerCase();
    const lockKey = `login:user:${username}`;

    // Per-username lockout. It counts attempts for names that do not exist too, so it reveals nothing about which usernames exist.
    const state = await peek(lockKey);
    if (state.count >= LOGIN_MAX_FAILURES) {
      const wait = secondsUntil(state.resetAt);
      abuseLog('login_locked', { username, ip: req.ip });
      return tooSoon(res, wait, 'Too many failed attempts. Please try again in a few minutes.');
    }

    const user = await User.findOne({ username }).select('+passwordHash');
    const passwordOk = await bcrypt.compare(req.body.password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !passwordOk) {
      const failures = await hit(lockKey, LOGIN_LOCK_MS);
      if (failures.count === LOGIN_MAX_FAILURES) abuseLog('login_lockout_started', { username, ip: req.ip });
      return res.status(401).json({ error: 'Incorrect username or password' });
    }

    await clear(lockKey);
    res.json({ token: issueToken(user), user: publicUser(user) });
  } catch (error) { next(error); }
});

router.get('/me', authenticate, (req, res) => {
  res.json({ user: { id: req.user.id, username: req.user.username, coins: req.user.coins, avatar: req.user.avatar } });
});

module.exports = router;
