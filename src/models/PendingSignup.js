const mongoose = require('mongoose');

// A sign-up that has not been confirmed by email yet. It is NOT an account: only /verify turns it into a User.
const pendingSignupSchema = new mongoose.Schema({
  emailNormalized: { type: String, required: true, unique: true },
  email: { type: String, required: true },
  username: { type: String, required: true },
  passwordHash: { type: String, required: true, select: false },
  codeHash: { type: String, required: true, select: false },   // HMAC of the OTP, never the OTP itself
  codeExpiresAt: { type: Date, required: true },                // OTP validity (OTP_TTL_MINUTES)
  attempts: { type: Number, default: 0 },                       // wrong guesses for the current code
  lastSentAt: { type: Date, required: true },
  consumedAt: { type: Date, default: null },                    // set when the code was used; kept briefly so a retried request gets the same answer
  userId: { type: mongoose.Schema.Types.ObjectId, default: null }, // the account this sign-up created
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true }                     // the whole pending record is deleted after this (TTL index)
}, { versionKey: false });

pendingSignupSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.PendingSignup || mongoose.model('PendingSignup', pendingSignupSchema);
