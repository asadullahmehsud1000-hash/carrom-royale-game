const jwt = require('jsonwebtoken');
const User = require('../models/User');
const env = require('../config/env');

async function authenticateSocket(socket, next) {
  try {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (!token) return next(new Error('Authentication required'));
    const payload = jwt.verify(token, env.JWT_SECRET);
    const user = await User.findById(payload.sub).select('username coins avatar tokenVersion');
    if (!user) return next(new Error('Account not found'));
    if ((payload.v || 0) !== (user.tokenVersion || 0)) return next(new Error('Invalid or expired token'));
    socket.data.user = { id: user.id, username: user.username, coins: user.coins, avatar: user.avatar };
    next();
  } catch (_error) {
    next(new Error('Invalid or expired token'));
  }
}

module.exports = { authenticateSocket };
