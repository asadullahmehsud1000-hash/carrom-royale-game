const mongoose = require('mongoose');

const matchRecordSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true },
  mode: { type: String, required: true },
  playerCount: { type: Number, required: true },
  team: { type: Boolean, default: false },
  area: { type: Number, required: true },
  fee: { type: Number, required: true },
  players: [{ userId: mongoose.Schema.Types.ObjectId, username: String, seat: Number, score: Number }],
  winnerIds: [mongoose.Schema.Types.ObjectId],
  startedAt: Date,
  finishedAt: Date,
  durationMs: Number
}, { versionKey: false });

matchRecordSchema.index({ 'players.userId': 1, finishedAt: -1 });
matchRecordSchema.index({ winnerIds: 1 });

module.exports = mongoose.models.MatchRecord || mongoose.model('MatchRecord', matchRecordSchema);
