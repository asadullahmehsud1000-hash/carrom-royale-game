const { rateLimit } = require('express-rate-limit');
const { MongoRateStore } = require('../services/rateStore');
const { abuseLog } = require('../services/abuseLog');

const MINUTE = 60 * 1000;

/*
 * Per-IP limits backed by MongoDB (shared by every serverless instance).
 *
 * No block lasts longer than 3 minutes: the windows are short, so a player who hits a limit just waits a moment
 * (the usual practice for sign-up / login throttling is a few minutes, not hours). express-rate-limit adds the
 * Retry-After header itself; the body tells the player exactly how long to wait.
 * Preflights are skipped so they never use up the budget. `app.set('trust proxy', 1)` in app.js makes req.ip the real client IP.
 */
const WINDOW_MS = 3 * MINUTE;

function waitText(seconds) {
  if (seconds <= 90) return `${seconds} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}

function limiter(name, { limit, what }) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new MongoRateStore(name),
    skip: (req) => req.method === 'OPTIONS',
    handler: (req, res) => {
      const resetTime = req.rateLimit && req.rateLimit.resetTime;
      const seconds = Math.min(WINDOW_MS / 1000, Math.max(1, resetTime ? Math.ceil((resetTime.getTime() - Date.now()) / 1000) : WINDOW_MS / 1000));
      abuseLog('rate_limited', { limiter: name, ip: req.ip, path: req.originalUrl.split('?')[0] });
      res.status(429).json({ error: `Too many ${what}. Please try again in ${waitText(seconds)}.`, retryAfterSeconds: seconds });
    }
  });
}

/* TEMPORARILY DISABLED ("too many attempts" per-IP limits). To switch them back on, delete the passthrough block below and uncomment this one.
module.exports = {
  registerIp: limiter('register', { limit: 10, what: 'sign-up attempts' }),
  loginIp: limiter('login', { limit: 15, what: 'login attempts' }),
  verifyIp: limiter('verify', { limit: 15, what: 'code attempts' }),
  resendIp: limiter('resend', { limit: 5, what: 'code requests' }),
  forgotIp: limiter('forgot', { limit: 5, what: 'password reset requests' }),
  resetIp: limiter('reset', { limit: 15, what: 'reset attempts' }),
  DAY: 24 * 60 * MINUTE,
  WINDOW_MS
};
*/
const passthrough = (req, res, next) => next();
module.exports = {
  registerIp: passthrough,
  loginIp: passthrough,
  verifyIp: passthrough,
  resendIp: passthrough,
  forgotIp: passthrough,
  resetIp: passthrough,
  DAY: 24 * 60 * MINUTE,
  WINDOW_MS
};
