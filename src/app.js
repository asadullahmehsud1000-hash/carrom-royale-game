const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const healthRoutes = require('./routes/health.routes');
const authRoutes = require('./routes/auth.routes');
const walletRoutes = require('./routes/wallet.routes');
const matchesRoutes = require('./routes/matches.routes');
const env = require('./config/env');

const app = express();
const allowedOrigins = env.CLIENT_ORIGIN.split(',').map(origin => origin.trim());
const corsOrigin = (origin, callback) => {
  if (origin === 'null' && env.ALLOW_NULL_ORIGIN) {
    console.info('[CORS] Allowed sandboxed null origin for testing');
    return callback(null, true);
  }
  if (!origin || allowedOrigins.includes(origin)) {
    return callback(null, true);
  }
  console.warn('[CORS] Blocked origin:', origin);
  return callback(null, false);
};

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: '32kb' }));
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/matches', matchesRoutes);
app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(error.status || 500).json({ error: error.status ? error.message : 'Internal server error' });
});

module.exports = app;
