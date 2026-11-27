const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('../models/User');
const WalletTransaction = require('../models/WalletTransaction');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const env = require('../config/env');
const { rateLimit } = require('express-rate-limit');

// Brute-force / abuse protection. The null origin is open to any sandboxed page, so limit per IP.
// Preflights are skipped so they don't eat the budget. NOTE: the default in-memory store is
// per serverless instance, so this is best-effort; use a shared store (Redis) for hard limits.
const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => req.method === 'OPTIONS',
  message: { error: 'Too many attempts. Please try again in a minute.' }
});

const usernameSchema = z.string().trim().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/);
const loginCredentials = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(100)
});
const registerCredentials = z.object({
  username: usernameSchema,
  password: z.string().min(12, 'Use at least 12 characters')
    .max(100)
    .regex(/[a-z]/, 'Include a lowercase letter')
    .regex(/[A-Z]/, 'Include an uppercase letter')
    .regex(/[0-9]/, 'Include a number')
    .regex(/[^A-Za-z0-9]/, 'Include a symbol')
});

function issueToken(user) {
  return jwt.sign({ sub: user.id }, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

router.post('/register', authLimiter, validate(registerCredentials), async (req, res, next) => {
  try {
    const username = req.body.username.toLowerCase();
    const passwordHash = await bcrypt.hash(req.body.password, 12);
    const user = await User.create({ username, passwordHash });
    await WalletTransaction.create({ userId: user.id, kind: 'initial', amount: 5000, balanceAfter: 5000 });
    res.status(201).json({ token: issueToken(user), user: { id: user.id, username: user.username, coins: user.coins, avatar: user.avatar } });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'Username is already taken' });
    next(error);
  }
});

router.post('/login', authLimiter, validate(loginCredentials), async (req, res, next) => {
  try {
    const user = await User.findOne({ username: req.body.username.toLowerCase() }).select('+passwordHash');
    if (!user || !(await bcrypt.compare(req.body.password, user.passwordHash))) {
      return res.status(401).json({ error: 'Incorrect username or password' });
    }
    res.json({ token: issueToken(user), user: { id: user.id, username: user.username, coins: user.coins, avatar: user.avatar } });
  } catch (error) { next(error); }
});

router.get('/me', authenticate, (req, res) => {
  res.json({ user: { id: req.user.id, username: req.user.username, coins: req.user.coins, avatar: req.user.avatar } });
});

module.exports = router;
