const User = require('../models/User');
const WalletTransaction = require('../models/WalletTransaction');

/*
 * Every money movement of a match is recorded once per (player, match, kind): the unique index on WalletTransaction turns a
 * repeated call (retry, race, recovery running twice) into a no-op instead of a second payment.
 */
const isDuplicate = (error) => error && error.code === 11000;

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
    await User.updateOne({ _id: userId }, { $inc: { coins: amount } }); // undo: the fee was not recorded
    throw error;
  }
  return user;
}

/** Add coins and record them; if this (player, match, kind) was already recorded, undo the addition and do nothing. */
async function addOnce(userId, amount, matchId, kind) {
  if (amount <= 0) return;
  const user = await User.findByIdAndUpdate(userId, { $inc: { coins: amount } }, { new: true });
  if (!user) return;
  try {
    await WalletTransaction.create({ userId, matchId, kind, amount, balanceAfter: user.coins });
  } catch (error) {
    await User.updateOne({ _id: userId }, { $inc: { coins: -amount } });
    if (!isDuplicate(error)) throw error;
  }
}

const credit = (userId, amount, matchId) => addOnce(userId, amount, matchId, 'match_prize');
const refund = (userId, amount, matchId) => addOnce(userId, amount, matchId, 'refund');

module.exports = { debit, credit, refund };
