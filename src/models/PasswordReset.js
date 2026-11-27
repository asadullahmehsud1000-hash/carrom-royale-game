const mongoose = require('mongoose');

// A pending "forgot password" request. Same shape and rules as PendingSignup: a hashed code, an expiry, limited guesses,
// and the used record is kept for a moment so that a repeated request (lost reply) is answered the same way.
const passwordResetSchema = new mongoose.Schema({
  emailNormalized: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  email: { type: String, required: true },
  codeHash: { type: String, required: true, select: false },
  codeExpiresAt: { type: Date, required: true },
  attempts: { type: Number, default: 0 },
  lastSentAt: { type: Date, required: true },
  consumedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true }   // the record is deleted after this (TTL index)
}, { versionKey: false });

passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.PasswordReset || mongoose.model('PasswordReset', passwordResetSchema);
