const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const healthRoutes = require('./routes/health.routes');
const authRoutes = require('./routes/auth.routes');
const walletRoutes = require('./routes/wallet.routes');
const matchesRoutes = require('./routes/matches.routes');
const { connectDatabase } = require('./config/database');
const { isOriginAllowed } = require('./config/origins');

const app = express();

// Behind Vercel's proxy: use the real client IP (needed by the auth rate limiter).
app.set('trust proxy', 1);

// The game runs in a sandboxed Astrocade iframe, so its requests arrive with Origin: "null" (see config/origins.js).
const corsOptions = (req, callback) => {
  const origin = req.header('Origin');
  const isNull = origin === 'null';
  const allowed = isOriginAllowed(origin);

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

// How many players are connected right now. Only the always-on game server knows this; on Vercel it answers online: null.
const presenceLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false, skip: (req) => req.method === 'OPTIONS' });
app.get('/api/presence', presenceLimiter, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(req.app.locals.presence ? req.app.locals.presence() : { online: null });
});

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