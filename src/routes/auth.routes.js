const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('../models/User');
const PendingSignup = require('../models/PendingSignup');
const PasswordReset = require('../models/PasswordReset');
const WalletTransaction = require('../models/WalletTransaction');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { registerIp, loginIp, verifyIp, resendIp, forgotIp, resetIp, DAY } = require('../middleware/rateLimits');
const { hit, clear, decrement, secondsUntil } = require('../services/rateStore');
const { generateCode, hashCode, codeMatches } = require('../services/otp');
const { sendMail, verificationEmail, passwordResetEmail } = require('../services/mailer');
const { abuseLog } = require('../services/abuseLog');
const { normalizeEmail, isDisposableDomain, maskEmail } = require('../utils/email');
const env = require('../config/env');

const OTP_MAX_ATTEMPTS = 5;                  // wrong guesses allowed per code
const PENDING_LIFETIME_MS = 60 * 60 * 1000;  // an unverified sign-up is deleted after an hour
const VERIFY_GRACE_MS = 2 * 60 * 1000;       // a retried /verify of a code that was just used gets the same successful answer
const LOGIN_MAX_ATTEMPTS = 5;                // per username ...
const LOGIN_LOCK_MS = 3 * 60 * 1000;         // ... within 3 minutes; then the account is paused until the window ends
// A valid bcrypt hash of a throwaway string: compared when the username does not exist, so timing does not reveal it.
const DUMMY_HASH = '$2b$12$vnh7qHdg4ieGZf7DF/QPhexA/tfFNetf/GdaAwi5PLfblPG57.8Ee';

/*
 * CONCURRENCY RULES used throughout this file
 *  - Never "read, decide, write". Anything that must happen at most N times (guesses, sends, attempts) is claimed with ONE
 *    atomic database operation first (findOneAndUpdate with a condition, or an insert protected by a unique index).
 *  - Operations the client may repeat (lost response, double tap, autofill firing twice) are idempotent: repeating them
 *    returns the same successful result instead of an "expired / already used" error.
 */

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
const forgotSchema = z.object({ email: emailSchema }).strict();
const resetSchema = z.object({ email: emailSchema, code: codeSchema, password: newPasswordSchema }).strict();
const loginSchema = z.object({ username: usernameSchema, password: z.string().min(8).max(100) }).strict();

/* ---------- helpers ---------- */
function issueToken(user) {
  return jwt.sign({ sub: user.id, v: user.tokenVersion || 0 }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

const publicUser = (user) => ({ id: user.id, username: user.username, coins: user.coins, avatar: user.avatar });

function tooSoon(res, seconds, message, extra = {}) {
  res.set('Retry-After', String(seconds));
  return res.status(429).json({ error: message, retryAfterSeconds: seconds, ...extra });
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

const todayKey = () => `email:global:${new Date().toISOString().slice(0, 10)}`;

/** Per-address and global daily caps (abuse backstops), so a flood cannot burn the sending quota. Returns an error spec or null. */
async function reserveEmailSend(email, emailNormalized) {
  const addr = await hit(`email:addr:${emailNormalized}`, DAY);
  if (addr.count > env.EMAIL_ADDRESS_DAILY_CAP) {
    abuseLog('email_address_cap', { mailbox: maskEmail(email) });
    return { status: 429, error: 'This email address has received too many codes today. Please try again tomorrow or use a different email.', retryAfter: secondsUntil(addr.resetAt) };
  }
  const global = await hit(todayKey(), DAY);
  if (global.count > env.EMAIL_GLOBAL_DAILY_CAP) {
    await decrement(`email:addr:${emailNormalized}`);
    abuseLog('email_global_cap', { cap: env.EMAIL_GLOBAL_DAILY_CAP });
    return { status: 503, error: 'Verification emails are temporarily unavailable. Please try again later.', retryAfter: secondsUntil(global.resetAt) };
  }
  return null;
}

/** Give the counts back when no email was actually sent (request refused, or delivery failed). */
async function releaseEmailSend(emailNormalized) {
  await decrement(`email:addr:${emailNormalized}`);
  await decrement(todayKey());
}

function capResponse(res, cap) {
  res.set('Retry-After', String(cap.retryAfter));
  return res.status(cap.status).json({ error: cap.error, retryAfterSeconds: cap.retryAfter });
}

/** Seconds left of the resend cooldown for a pending sign-up (0 when a new code may be sent). */
function cooldownLeft(pending) {
  return Math.max(0, Math.ceil((pending.lastSentAt.getTime() + env.EMAIL_RESEND_COOLDOWN_SECONDS * 1000 - Date.now()) / 1000));
}

function cooldownReply(res, pending) {
  const wait = pending ? Math.max(1, cooldownLeft(pending)) : env.EMAIL_RESEND_COOLDOWN_SECONDS;
  return tooSoon(res, wait, `A code was just sent. Please wait ${wait} seconds before asking for another.`, { cooldown: true });
}

/**
 * Atomically take the right to send a code for this mailbox. Exactly one of any number of simultaneous requests gets it:
 * either the pending record's cooldown has elapsed and ONE update wins, or the record does not exist and ONE insert wins
 * (the unique index on emailNormalized rejects the rest).
 */
async function claimSendSlot(emailNormalized, fields) {
  const cutoff = new Date(Date.now() - env.EMAIL_RESEND_COOLDOWN_SECONDS * 1000);
  const updated = await PendingSignup.findOneAndUpdate(
    { emailNormalized, consumedAt: null, lastSentAt: { $lte: cutoff } }, { $set: fields }, { returnDocument: 'after' }
  );
  if (updated) return true;
  try {
    await PendingSignup.create({ emailNormalized, createdAt: new Date(), ...fields });
    return true;
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
}

/** Fields that describe a freshly issued code. */
function newCodeFields(emailNormalized, code) {
  const now = Date.now();
  return {
    codeHash: hashCode(emailNormalized, code),
    codeExpiresAt: new Date(now + env.OTP_TTL_MINUTES * 60 * 1000),
    attempts: 0,
    lastSentAt: new Date(now),
    expiresAt: new Date(now + PENDING_LIFETIME_MS)
  };
}

/** Email failed to go out: free the cooldown and the counts so the player can try again at once. */
async function sendCode(res, email, emailNormalized, code) {
  try {
    await sendMail({ to: email, ...verificationEmail(code) });
    return true;
  } catch (error) {
    console.error('Verification email failed:', { name: error.name, code: error.code, message: error.message, mailbox: maskEmail(email) });
    await PendingSignup.updateOne({ emailNormalized }, { $set: { lastSentAt: new Date(0) } });
    await releaseEmailSend(emailNormalized);
    res.status(503).json({ error: 'We could not send the verification email. Please try again in a moment.' });
    return false;
  }
}

/* ---------- step 1: start sign-up (creates a PENDING record and emails a code, never an account) ---------- */
router.post('/register', registerIp, validate(registerSchema), async (req, res, next) => {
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

    const cap = await reserveEmailSend(email, emailNormalized);
    if (cap) return capResponse(res, cap);

    const code = generateCode();
    const claimed = await claimSendSlot(emailNormalized, {
      email,
      username: username.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 12),
      consumedAt: null,
      userId: null,
      ...newCodeFields(emailNormalized, code)
    });
    if (!claimed) { // a code for this mailbox was sent moments ago (maybe by a request that overlapped this one)
      await releaseEmailSend(emailNormalized);
      return cooldownReply(res, await PendingSignup.findOne({ emailNormalized }));
    }

    if (!(await sendCode(res, email, emailNormalized, code))) return undefined;
    res.json(verificationStarted(email));
  } catch (error) { next(error); }
});

/* ---------- step 2: confirm the code; only now is the account created (safe to repeat) ---------- */
router.post('/verify', verifyIp, validate(verifySchema), async (req, res, next) => {
  try {
    const { email, code } = req.body;
    const emailNormalized = normalizeEmail(email);
    const bad = (status, error, kind) => res.status(status).json({ error, code: kind });

    // Spend one guess ATOMICALLY. However many requests arrive at once, at most OTP_MAX_ATTEMPTS are ever evaluated.
    const pending = await PendingSignup.findOneAndUpdate(
      { emailNormalized, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'before' }
    ).select('+passwordHash +codeHash');
    if (!pending) {
      if (await PendingSignup.exists({ emailNormalized })) return bad(400, 'Too many wrong codes. Tap Resend to get a new code.', 'locked');
      return bad(400, 'That code is invalid or has expired. Tap Resend to get a new one.', 'invalid');
    }

    if (!codeMatches(emailNormalized, code, pending.codeHash)) {
      const left = OTP_MAX_ATTEMPTS - (pending.attempts + 1);
      abuseLog('otp_failed', { mailbox: maskEmail(pending.email), attemptsLeft: left, ip: req.ip });
      return left > 0
        ? bad(400, `Incorrect code. ${left} ${left === 1 ? 'try' : 'tries'} left.`, 'incorrect')
        : bad(400, 'Too many wrong codes. Tap Resend to get a new code.', 'locked');
    }

    const now = Date.now();
    if (pending.consumedAt) {
      // The code was already used by this same sign-up (a lost response, or two requests at once). Same answer again, for a short while.
      if (now - pending.consumedAt.getTime() > VERIFY_GRACE_MS) return bad(400, 'That code was already used. If you have an account, please log in.', 'used');
    } else if (pending.codeExpiresAt.getTime() <= now) {
      return bad(400, 'This code has expired. Tap Resend to get a new one.', 'expired');
    }

    // Find or create the account. Unique indexes on username / emailNormalized make this safe when two requests race:
    // the loser of the insert simply finds the account the winner just created.
    let user = await User.findOne({ emailNormalized });
    if (user) {
      if (user.username !== pending.username) return bad(409, 'An account with this email already exists. Please log in.', 'exists');
    } else {
      try {
        user = await User.create({
          username: pending.username,
          email: pending.email,
          emailNormalized,
          emailVerified: true,
          passwordHash: pending.passwordHash
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        user = await User.findOne({ emailNormalized, username: pending.username });
        if (!user) return bad(409, 'That username was just taken. Please sign up again with a different username.', 'username_taken');
      }
    }

    await WalletTransaction.updateOne({ userId: user._id, kind: 'initial' }, { $setOnInsert: { amount: 5000, balanceAfter: 5000 } }, { upsert: true })
      .catch((error) => { if (error.code !== 11000) throw error; }); // the twin request already recorded the starting balance
    // Keep the used record for a moment (instead of deleting it) so a repeat of this request is answered, then let the TTL index remove it.
    await PendingSignup.updateOne({ _id: pending._id, consumedAt: null }, { $set: { consumedAt: new Date(now), userId: user._id, expiresAt: new Date(now + VERIFY_GRACE_MS) } });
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
    if (!pending || pending.consumedAt) return res.json(verificationStarted(email));

    const cap = await reserveEmailSend(pending.email, emailNormalized);
    if (cap) return capResponse(res, cap);

    const code = generateCode();
    const claimed = await PendingSignup.findOneAndUpdate(
      { _id: pending._id, consumedAt: null, lastSentAt: { $lte: new Date(Date.now() - env.EMAIL_RESEND_COOLDOWN_SECONDS * 1000) } },
      { $set: newCodeFields(emailNormalized, code) },
      { returnDocument: 'after' }
    );
    if (!claimed) { // cooldown still running (or a twin request just won)
      await releaseEmailSend(emailNormalized);
      return cooldownReply(res, await PendingSignup.findOne({ emailNormalized }));
    }

    if (!(await sendCode(res, pending.email, emailNormalized, code))) return undefined;
    res.json(verificationStarted(pending.email));
  } catch (error) { next(error); }
});

/* ---------- forgot password: a code by email, then a new password ---------- */

/** What the client needs to show the reset screen. Identical whether or not an account exists for the address. */
function resetStarted(email) {
  return { status: 'reset_required', email: maskEmail(email), expiresInSeconds: env.OTP_TTL_MINUTES * 60, resendAfterSeconds: env.EMAIL_RESEND_COOLDOWN_SECONDS };
}

router.post('/forgot', forgotIp, validate(forgotSchema), async (req, res, next) => {
  try {
    const { email } = req.body;
    const emailNormalized = normalizeEmail(email);

    // One request per cooldown per address, counted for every address (known or not) so the answer reveals nothing.
    const slotKey = `reset:slot:${emailNormalized}`;
    const slot = await hit(slotKey, env.EMAIL_RESEND_COOLDOWN_SECONDS * 1000);
    if (slot.count > 1) {
      const wait = secondsUntil(slot.resetAt);
      return tooSoon(res, wait, `A code was just requested. Please wait ${wait} seconds before asking again.`, { cooldown: true });
    }

    const user = await User.findOne({ emailNormalized, emailVerified: true }).select('email');
    if (!user) return res.json(resetStarted(email)); // same answer, nothing is sent

    const cap = await reserveEmailSend(user.email, emailNormalized);
    if (cap) { await clear(slotKey); return capResponse(res, cap); }

    const code = generateCode();
    await PasswordReset.findOneAndUpdate({ emailNormalized }, {
      $set: { userId: user._id, email: user.email, consumedAt: null, ...newCodeFields(emailNormalized, code) },
      $setOnInsert: { createdAt: new Date() }
    }, { upsert: true });

    try {
      await sendMail({ to: user.email, ...passwordResetEmail(code) });
    } catch (error) {
      console.error('Password reset email failed:', { name: error.name, code: error.code, message: error.message, mailbox: maskEmail(user.email) });
      await clear(slotKey);
      await releaseEmailSend(emailNormalized);
      return res.status(503).json({ error: 'We could not send the email. Please try again in a moment.' });
    }
    res.json(resetStarted(user.email));
  } catch (error) { next(error); }
});

router.post('/reset', resetIp, validate(resetSchema), async (req, res, next) => {
  try {
    const { email, code, password } = req.body;
    const emailNormalized = normalizeEmail(email);
    const bad = (status, error, kind) => res.status(status).json({ error, code: kind });

    // Spend one guess atomically (same rule as the sign-up code): at most OTP_MAX_ATTEMPTS are ever evaluated.
    const pending = await PasswordReset.findOneAndUpdate(
      { emailNormalized, attempts: { $lt: OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'before' }
    ).select('+codeHash');
    if (!pending) {
      if (await PasswordReset.exists({ emailNormalized })) return bad(400, 'Too many wrong codes. Ask for a new code.', 'locked');
      return bad(400, 'That code is invalid or has expired. Ask for a new one.', 'invalid');
    }

    if (!codeMatches(emailNormalized, code, pending.codeHash)) {
      const left = OTP_MAX_ATTEMPTS - (pending.attempts + 1);
      abuseLog('reset_otp_failed', { mailbox: maskEmail(pending.email), attemptsLeft: left, ip: req.ip });
      return left > 0
        ? bad(400, `Incorrect code. ${left} ${left === 1 ? 'try' : 'tries'} left.`, 'incorrect')
        : bad(400, 'Too many wrong codes. Ask for a new code.', 'locked');
    }

    const now = Date.now();
    if (pending.consumedAt) {
      // Already used by this same request moments ago (lost reply, double tap): answer the same way, change nothing.
      if (now - pending.consumedAt.getTime() > VERIFY_GRACE_MS) return bad(400, 'That code was already used. Please log in with your new password.', 'used');
    } else if (pending.codeExpiresAt.getTime() <= now) {
      return bad(400, 'This code has expired. Ask for a new one.', 'expired');
    }

    const user = await User.findById(pending.userId);
    if (!user) return bad(400, 'That code is invalid or has expired. Ask for a new one.', 'invalid');

    if (!pending.consumedAt) {
      const passwordHash = await bcrypt.hash(password, 12);
      // Claim the code atomically: if two requests carry the same code, exactly one changes the password.
      const claimed = await PasswordReset.findOneAndUpdate(
        { _id: pending._id, consumedAt: null },
        { $set: { consumedAt: new Date(now), expiresAt: new Date(now + VERIFY_GRACE_MS) } }
      );
      if (claimed) {
        await User.updateOne({ _id: user._id }, { $set: { passwordHash }, $inc: { tokenVersion: 1 } }); // every older login session stops working
        await clear(`login:user:${user.username}`); // a locked-out account becomes usable again
        abuseLog('password_reset', { mailbox: maskEmail(pending.email) });
      }
    }
    const current = await User.findById(user._id); // fresh copy: carries the raised token version
    res.json({ token: issueToken(current), user: publicUser(current) });
  } catch (error) { next(error); }
});

/* ---------- login ---------- */
router.post('/login', loginIp, validate(loginSchema), async (req, res, next) => {
  try {
    const username = req.body.username.toLowerCase();
    const lockKey = `login:user:${username}`;

    // Count the attempt FIRST (atomic), then check the password. Parallel guesses cannot sneak past the limit, and it counts
    // names that do not exist too, so it reveals nothing about which usernames exist. A success clears the counter.
    const attempt = await hit(lockKey, LOGIN_LOCK_MS);
    if (attempt.count > LOGIN_MAX_ATTEMPTS) {
      const wait = secondsUntil(attempt.resetAt);
      if (attempt.count === LOGIN_MAX_ATTEMPTS + 1) abuseLog('login_lockout_started', { username, ip: req.ip });
      return tooSoon(res, wait, `Too many login attempts for this account. Please try again in ${wait > 90 ? Math.ceil(wait / 60) + ' minutes' : wait + ' seconds'}.`);
    }

    const user = await User.findOne({ username }).select('+passwordHash');
    const passwordOk = await bcrypt.compare(req.body.password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !passwordOk) return res.status(401).json({ error: 'Incorrect username or password' });

    await clear(lockKey);
    res.json({ token: issueToken(user), user: publicUser(user) });
  } catch (error) { next(error); }
});

router.get('/me', authenticate, (req, res) => {
  res.json({ user: { id: req.user.id, username: req.user.username, coins: req.user.coins, avatar: req.user.avatar } });
});

module.exports = router;
