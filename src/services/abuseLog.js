/*
 * One-line JSON abuse signals for the Vercel logs (429s, lockouts, blocked domains, failed codes).
 * Callers pass only non-sensitive fields: never passwords, tokens, OTP codes or full email addresses.
 */
function abuseLog(event, details = {}) {
  console.warn(JSON.stringify({ abuse: event, at: new Date().toISOString(), ...details }));
}

module.exports = { abuseLog };
