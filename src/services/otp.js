const crypto = require('node:crypto');
const env = require('../config/env');

/** 6-digit code from the OS CSPRNG (randomInt is uniform, no modulo bias). */
function generateCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Keyed hash bound to the mailbox, so a leaked database row cannot be brute-forced offline without the server secret. */
function hashCode(emailNormalized, code) {
  return crypto.createHmac('sha256', env.JWT_SECRET).update(`otp:${emailNormalized}:${code}`).digest('hex');
}

/** Constant-time comparison of a submitted code against the stored hash. */
function codeMatches(emailNormalized, code, storedHash) {
  const a = Buffer.from(hashCode(emailNormalized, String(code)), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { generateCode, hashCode, codeMatches };
