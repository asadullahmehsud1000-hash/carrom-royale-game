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
const corsOptions = (req, callback) => {
  const origin = req.header('Origin');
  const isNull = origin === 'null';
  const ok = !origin || isNull || allowedOrigins.includes(origin);
  callback(null, {
    origin: ok,
    credentials: !isNull && !!origin, // no credentials for the null origin
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
};
app.use(cors(corsOptions));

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
