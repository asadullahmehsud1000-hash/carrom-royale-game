const { rateLimit } = require('express-rate-limit');
const { MongoRateStore } = require('../services/rateStore');
const { abuseLog } = require('../services/abuseLog');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/*
 * Per-IP limits backed by MongoDB (shared by every serverless instance).
 * express-rate-limit adds the Retry-After header itself when it answers 429.
 * Preflights are skipped so they never use up the budget. `app.set('trust proxy', 1)` in app.js makes req.ip the real client IP.
 */
function limiter(name, { windowMs, limit, message }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new MongoRateStore(name),
    skip: (req) => req.method === 'OPTIONS',
    handler: (req, res) => {
      abuseLog('rate_limited', { limiter: name, ip: req.ip, path: req.originalUrl.split('?')[0] });
      res.status(429).json({ error: message });
    }
  });
}

module.exports = {
  registerHourly: limiter('register-hour', { windowMs: HOUR, limit: 5, message: 'Too many sign-up attempts. Please try again in an hour.' }),
  registerDaily: limiter('register-day', { windowMs: DAY, limit: 20, message: 'Too many sign-up attempts today. Please try again tomorrow.' }),
  loginIp: limiter('login', { windowMs: 15 * MINUTE, limit: 10, message: 'Too many login attempts. Please wait a few minutes and try again.' }),
  verifyIp: limiter('verify', { windowMs: 15 * MINUTE, limit: 10, message: 'Too many verification attempts. Please wait a few minutes and try again.' }),
  resendIp: limiter('resend', { windowMs: HOUR, limit: 5, message: 'Too many code requests. Please try again later.' }),
  DAY
};
