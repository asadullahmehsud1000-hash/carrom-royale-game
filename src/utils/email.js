const { z } = require('zod');
const env = require('../config/env');

// Maintained community list (~120k throwaway domains). Update with: npm update disposable-email-domains
const disposable = new Set(require('disposable-email-domains'));
const extraBlocked = new Set(env.EXTRA_BLOCKED_EMAIL_DOMAINS.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean));

const emailSchema = z.string().trim().toLowerCase().max(254).email();

/** Lower-cased, trimmed address used for sending. Returns null if it is not a valid address. */
function cleanEmail(value) {
  const parsed = emailSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Canonical form used to stop one mailbox being registered many times:
 * Gmail ignores dots and "+tag" in the local part, and googlemail.com is the same mailbox as gmail.com.
 * Other providers: only lower-case (their dots/plus rules are not universal).
 */
function normalizeEmail(email) {
  const [local, domainRaw] = email.split('@');
  let domain = domainRaw;
  let name = local;
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') name = name.split('+')[0].replace(/\./g, '');
  return `${name}@${domain}`;
}

/** True if the domain, or any parent domain (a.b.mailinator.com -> b.mailinator.com -> mailinator.com), is blocked. */
function isDisposableDomain(email) {
  const labels = email.split('@')[1].split('.');
  for (let i = 0; i < labels.length - 1; i += 1) {
    const domain = labels.slice(i).join('.');
    if (disposable.has(domain) || extraBlocked.has(domain)) return true;
  }
  return false;
}

/** "john.doe@gmail.com" -> "j***@gmail.com" (for logs and for showing the user where the code went). */
function maskEmail(email) {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

module.exports = { cleanEmail, normalizeEmail, isDisposableDomain, maskEmail };
