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
  RECONNECT_GRACE_MS: z.coerce.number().int().positive().default(30000)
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
