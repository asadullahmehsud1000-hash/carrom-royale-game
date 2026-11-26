const User = require('../models/User');
const WalletTransaction = require('../models/WalletTransaction');

async function debit(userId, amount, matchId) {
  const user = await User.findOneAndUpdate(
    { _id: userId, coins: { $gte: amount } },
    { $inc: { coins: -amount } },
    { new: true }
  );
  if (!user) throw Object.assign(new Error('Not enough coins to enter this match'), { status: 409 });
  try {
    await WalletTransaction.create({ userId, matchId, kind: 'entry_fee', amount: -amount, balanceAfter: user.coins });
  } catch (error) {
    await User.updateOne({ _id: userId }, { $inc: { coins: amount } });
    throw error;
  }
  return user;
}

async function credit(userId, amount, matchId) {
  if (amount <= 0) return;
  const user = await User.findByIdAndUpdate(userId, { $inc: { coins: amount } }, { new: true });
  if (user) await WalletTransaction.create({ userId, matchId, kind: 'match_prize', amount, balanceAfter: user.coins });
}

async function refund(userId, amount, matchId) {
  if (amount <= 0) return;
  const user = await User.findByIdAndUpdate(userId, { $inc: { coins: amount } }, { new: true });
  if (user) await WalletTransaction.create({ userId, matchId, kind: 'refund', amount, balanceAfter: user.coins });
}

module.exports = { debit, credit, refund };
