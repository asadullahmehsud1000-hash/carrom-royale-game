const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, trim: true, minlength: 3, maxlength: 20, unique: true, lowercase: true },
  // Accounts created before email verification existed have no email; new accounts always do.
  email: { type: String, trim: true, lowercase: true, maxlength: 254 },
  emailNormalized: { type: String, maxlength: 254 },
  emailVerified: { type: Boolean, default: false },
  passwordHash: { type: String, required: true, select: false },
  coins: { type: Number, default: 5000, min: 0 },
  avatar: { type: Number, default: 0, min: 0 },
  tokenVersion: { type: Number, default: 0 }, // login tokens carry this number; a password reset raises it, which logs out every older session
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

// One account per real mailbox (after Gmail dot/+alias normalisation). Partial index so legacy users without an email don't collide.
userSchema.index({ emailNormalized: 1 }, { unique: true, partialFilterExpression: { emailNormalized: { $type: 'string' } } });

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
