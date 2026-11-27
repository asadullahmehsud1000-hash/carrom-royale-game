const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const healthRoutes = require('./routes/health.routes');
const authRoutes = require('./routes/auth.routes');
const walletRoutes = require('./routes/wallet.routes');
const matchesRoutes = require('./routes/matches.routes');
const env = require('./config/env');
const { connectDatabase } = require('./config/database');

const app = express();

// Behind Vercel's proxy: use the real client IP (needed by the auth rate limiter).
app.set('trust proxy', 1);

const allowedOrigins = (env.CLIENT_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// The game runs in a sandboxed Astrocade iframe, so its requests arrive with Origin: "null".
// env.js sets this to true only when ALLOW_NULL_ORIGIN is exactly the string "true".
const allowNullOrigin = env.ALLOW_NULL_ORIGIN === true;
if (process.env.ALLOW_NULL_ORIGIN && !allowNullOrigin && process.env.ALLOW_NULL_ORIGIN !== 'false') {
  console.warn('[CORS] ALLOW_NULL_ORIGIN is set but is not exactly "true"; the null origin stays blocked.');
}

const corsOptions = (req, callback) => {
  const origin = req.header('Origin');
  const isNull = origin === 'null';

  let allowed;
  if (!origin) allowed = true; // curl, server-to-server, same-origin
  else if (isNull) allowed = allowNullOrigin;
  else allowed = allowedOrigins.includes(origin);

  if (!allowed) console.warn('[CORS] Blocked origin:', origin);

  callback(null, {
    origin: allowed,
    credentials: !!origin && !isNull, // never send credentials to the null origin
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Retry-After'],
    maxAge: 600,
  });
};

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors(corsOptions)); // also answers OPTIONS preflight requests before any route runs
app.use(express.json({ limit: '32kb' }));

app.use('/api/health', healthRoutes);

// Open the MongoDB connection on demand (serverless has no startup hook). Preflights and
// /api/health are answered above/before this, so they never depend on the database.
app.use('/api', async (req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  try {
    await connectDatabase();
    next();
  } catch (error) {
    console.error('MongoDB connection failed:', { name: error.name, message: error.message, code: error.code });
    res.status(503).json({ error: 'Database unavailable' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/matches', matchesRoutes);

app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((error, _req, res, _next) => {
  console.error(error);
  res
    .status(error.status || 500)
    .json({ error: error.status ? error.message : 'Internal server error' });
});

module.exports = app;