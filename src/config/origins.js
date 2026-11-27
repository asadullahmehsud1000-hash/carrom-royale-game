const env = require('./env');

/*
 * Single source of truth for which browser origins may talk to the backend (REST API and Socket.IO).
 *  - no Origin header (curl, server-to-server, same-origin): allowed
 *  - "null" (sandboxed iframe such as Astrocade): allowed only when ALLOW_NULL_ORIGIN is exactly the string "true"
 *  - anything else: must be listed in CLIENT_ORIGIN (comma separated)
 */
const allowedOrigins = (env.CLIENT_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const allowNullOrigin = env.ALLOW_NULL_ORIGIN === true;
if (process.env.ALLOW_NULL_ORIGIN && !allowNullOrigin && process.env.ALLOW_NULL_ORIGIN !== 'false') {
  console.warn('[CORS] ALLOW_NULL_ORIGIN is set but is not exactly "true"; the null origin stays blocked.');
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (origin === 'null') return allowNullOrigin;
  return allowedOrigins.includes(origin);
}

module.exports = { isOriginAllowed };
