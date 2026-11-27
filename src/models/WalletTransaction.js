const mongoose = require('mongoose');

const walletTransactionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  matchId: { type: String, default: null, index: true },
  kind: { type: String, enum: ['initial', 'entry_fee', 'match_prize', 'refund'], required: true },
  amount: { type: Number, required: true },
  balanceAfter: { type: Number, required: true },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

// One entry fee, one prize and one refund per player per match, and one starting balance per account. These make it impossible
// to pay or charge twice, whatever retries or races happen (see services/wallet.service.js).
walletTransactionSchema.index({ userId: 1, matchId: 1, kind: 1 }, { unique: true, partialFilterExpression: { matchId: { $type: 'string' } } });
walletTransactionSchema.index({ userId: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: 'initial' } });

module.exports = mongoose.models.WalletTransaction || mongoose.model('WalletTransaction', walletTransactionSchema);
