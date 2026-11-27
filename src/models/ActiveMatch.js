const mongoose = require('mongoose');

/*
 * A match that has taken entry fees and has not finished yet. Matches live in the memory of one server process, so if that
 * process dies (restart, crash, redeploy) this record is what lets another run refund the players. See services/matchRecovery.js.
 */
const activeMatchSchema = new mongoose.Schema({
  _id: { type: String, required: true },                    // the matchId
  players: [{ type: String }],                              // user ids that were charged
  fee: { type: Number, required: true },
  status: { type: String, enum: ['active', 'refunding'], default: 'active' },
  lastBeat: { type: Date, default: Date.now },              // refreshed by the process that owns the match
  refundAt: { type: Date },                                 // when a sweeper claimed it for refunding
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

activeMatchSchema.index({ status: 1, lastBeat: 1 });

module.exports = mongoose.models.ActiveMatch || mongoose.model('ActiveMatch', activeMatchSchema);
