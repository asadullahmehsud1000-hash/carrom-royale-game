const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, trim: true, minlength: 3, maxlength: 20, unique: true, lowercase: true },
  passwordHash: { type: String, required: true, select: false },
  coins: { type: Number, default: 5000, min: 0 },
  avatar: { type: Number, default: 0, min: 0 },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
