const mongoose = require('mongoose');

// A short-lived invitation code ("share this code with your friend"). One active code per player; it disappears by itself.
const inviteCodeSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true },
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true }
}, { versionKey: false });

inviteCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.InviteCode || mongoose.model('InviteCode', inviteCodeSchema);
