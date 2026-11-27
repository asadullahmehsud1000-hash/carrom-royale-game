const ActiveMatch = require('../models/ActiveMatch');
const MatchRecord = require('../models/MatchRecord');
const WalletTransaction = require('../models/WalletTransaction');
const wallet = require('./wallet.service');
const env = require('../config/env');

/*
 * Refund safeguard for unfinished matches.
 *
 * Entry fees are taken when a match starts, but the match itself only exists in the memory of one server process. If that
 * process dies (restart, crash, redeploy) the players would lose their fee. So:
 *   1. every match is recorded in MongoDB (ActiveMatch) before any fee is taken, and removed when it finishes or is aborted;
 *   2. the process that owns a match refreshes its heartbeat every few seconds;
 *   3. a sweeper (on startup and then periodically) claims matches whose heartbeat went stale and refunds them.
 * Refunds are idempotent: they are decided from the wallet ledger (fee charged, not yet refunded, no prize paid), so running
 * the sweep twice, or from two processes, never pays anybody twice.
 */
const staleMs = () => env.ACTIVE_MATCH_STALE_SECONDS * 1000;

async function register(matchId, userIds, fee) {
  await ActiveMatch.create({ _id: matchId, players: userIds.map(String), fee });
}

async function remove(matchId) {
  await ActiveMatch.deleteOne({ _id: matchId });
}

/** False once a sweeper has taken the match over (then the owner must not pay out a prize any more). */
async function stillActive(matchId) {
  return Boolean(await ActiveMatch.exists({ _id: matchId, status: 'active' }));
}

async function heartbeat(ids) {
  if (ids.length) await ActiveMatch.updateMany({ _id: { $in: ids }, status: 'active' }, { $set: { lastBeat: new Date() } });
}

async function refundMatch(doc) {
  const matchId = String(doc._id);
  const finished = await MatchRecord.exists({ matchId }) || await WalletTransaction.exists({ matchId, kind: 'match_prize' });
  if (finished) {
    // The match reached its payout. Never add a refund on top of a prize; if the payout was cut short, a person must look at it.
    console.warn(JSON.stringify({ recovery: 'skipped-finished', matchId, note: 'match already paid out, entry fees not refunded' }));
    await ActiveMatch.deleteOne({ _id: doc._id });
    return 0;
  }
  let refunded = 0;
  for (const userId of doc.players) {
    const charged = await WalletTransaction.exists({ userId, matchId, kind: 'entry_fee' });
    const done = await WalletTransaction.exists({ userId, matchId, kind: 'refund' });
    if (charged && !done) { await wallet.refund(userId, doc.fee, matchId); refunded += 1; }
  }
  await ActiveMatch.deleteOne({ _id: doc._id });
  console.warn(JSON.stringify({ recovery: 'refunded', matchId, players: refunded, fee: doc.fee }));
  return refunded;
}

/**
 * Claim and refund every match whose owner stopped sending heartbeats. `ownIds` are matches this very process is running.
 * The claim is atomic, so two sweepers never work on the same match; a claim that itself stalls (crash mid-refund) is retried later.
 */
async function sweep(ownIds = []) {
  const cutoff = new Date(Date.now() - staleMs());
  let total = 0;
  for (;;) {
    const doc = await ActiveMatch.findOneAndUpdate(
      { _id: { $nin: ownIds }, $or: [{ status: 'active', lastBeat: { $lt: cutoff } }, { status: 'refunding', refundAt: { $lt: cutoff } }] },
      { $set: { status: 'refunding', refundAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!doc) break;
    try { total += await refundMatch(doc); } catch (error) { console.error('Match recovery failed:', error); break; }
  }
  return total;
}

/** Heartbeat for this process's matches plus the sweeper. Runs one sweep right away (that is the "on startup" refund). */
function start(manager) {
  const every = Math.max(1000, Math.floor(staleMs() / 3));
  const ids = () => [...manager.matches.keys()];
  const beat = () => heartbeat(ids()).catch(error => console.error('Match heartbeat failed:', error.message));
  const run = () => sweep(ids()).catch(error => console.error('Match sweep failed:', error.message));
  run();
  const timers = [setInterval(beat, every), setInterval(run, every)];
  timers.forEach(timer => timer.unref());
  return () => timers.forEach(clearInterval);
}

module.exports = { register, remove, stillActive, heartbeat, sweep, start };
