const dotenv = require('dotenv');
const { z } = require('zod');

dotenv.config();

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  CLIENT_ORIGIN: z.string().default('http://127.0.0.1:5500,http://localhost:5500'),
  // Only the exact string "true" enables it; anything else ("false", "TRUE", "", unset) is false.
  ALLOW_NULL_ORIGIN: z.string().optional().transform(value => value === 'true'),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/carrom_royale'),
  JWT_SECRET: z.string().min(16).default('local-development-secret-change-me'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  REDIS_URL: z.string().optional(),
  RECONNECT_GRACE_MS: z.coerce.number().int().positive().default(30000),

  // ---- email verification (OTP) ----
  // 'smtp' sends through nodemailer (Gmail app password works); 'console' only logs the code (local dev, refused in production).
  MAIL_PROVIDER: z.enum(['smtp', 'console']).default('smtp'),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  OTP_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  EMAIL_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(0).default(60),
  EMAIL_ADDRESS_DAILY_CAP: z.coerce.number().int().positive().default(15), // abuse backstop only: a real player never needs this many
  EMAIL_GLOBAL_DAILY_CAP: z.coerce.number().int().positive().default(300),
  EXTRA_BLOCKED_EMAIL_DOMAINS: z.string().default(''),

  // ---- unfinished-match refunds ----
  // A running match refreshes its heartbeat every third of this; no heartbeat for this long = its server died, refund the players.
  ACTIVE_MATCH_STALE_SECONDS: z.coerce.number().int().min(3).default(90),

  // ---- online capacity and turn rules ----
  ONLINE_MAX_SEATS: z.coerce.number().int().min(2).default(8),            // players that can be in running matches at once (free tier CPU is small)
  TURN_SECONDS: z.coerce.number().min(1).default(60),                      // time to play one turn
  FIRST_TURN_EXTRA_SECONDS: z.coerce.number().min(0).default(5),           // extra time on the very first turn (screen change)
  IDLE_WARNING_SECONDS: z.coerce.number().min(1).default(10),              // everyone timed out in a row: warning countdown before the match is ended
  MISSED_TURNS_FORFEIT: z.coerce.number().int().min(2).default(3),         // consecutive missed turns after which a player forfeits
  LOBBY_OFFER_SECONDS: z.coerce.number().min(1).default(15),               // how long a free seat is held for a player who is playing offline meanwhile

  // ---- friend invitations ----
  INVITE_SECONDS: z.coerce.number().min(1).default(60),                    // how long an invitation can be answered
  INVITE_CODE_MINUTES: z.coerce.number().min(1).default(20)                // how long an invitation code stays valid
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

if (parsed.data.NODE_ENV === 'production' && parsed.data.JWT_SECRET === 'local-development-secret-change-me') {
  throw new Error('Set a strong JWT_SECRET in production.');
}

if ((parsed.data.NODE_ENV === 'production' || process.env.VERCEL === '1') && !process.env.MONGODB_URI) {
  throw new Error('Set MONGODB_URI in the production environment.');
}

module.exports = parsed.data;
