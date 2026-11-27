const mongoose = require('mongoose');

/*
 * Shared counters for rate limits, cooldowns and daily caps.
 * Serverless instances share no memory, so these live in MongoDB (the database the project already uses).
 * One document per key: { _id: key, count, resetAt }. A TTL index removes expired documents.
 */
const COLLECTION = 'ratecounters';
let indexReady;

function collection() {
  const col = mongoose.connection.collection(COLLECTION);
  if (!indexReady) {
    indexReady = col.createIndex({ resetAt: 1 }, { expireAfterSeconds: 0 }).catch((error) => {
      indexReady = undefined;
      console.error('[rateStore] could not create TTL index:', error.message);
    });
  }
  return col;
}

/** Atomically add one hit to `key`. A new window starts when the previous one has expired. */
async function hit(key, windowMs) {
  const col = collection();
  const now = new Date();
  const newReset = new Date(now.getTime() + windowMs);
  const pipeline = [
    { $set: { _expired: { $lte: [{ $ifNull: ['$resetAt', new Date(0)] }, now] } } },
    {
      $set: {
        count: { $cond: ['$_expired', 1, { $add: [{ $ifNull: ['$count', 0] }, 1] }] },
        resetAt: { $cond: ['$_expired', newReset, '$resetAt'] }
      }
    },
    { $unset: '_expired' }
  ];
  const options = { upsert: true, returnDocument: 'after' };
  let doc;
  try {
    doc = await col.findOneAndUpdate({ _id: key }, pipeline, options);
  } catch (error) {
    if (error.code !== 11000) throw error; // two first requests raced to create the document: just retry once
    doc = await col.findOneAndUpdate({ _id: key }, pipeline, options);
  }
  return { count: doc.count, resetAt: doc.resetAt };
}

/** Current state of `key` without counting a hit. Returns { count: 0 } when there is no active window. */
async function peek(key) {
  const doc = await collection().findOne({ _id: key });
  if (!doc || doc.resetAt <= new Date()) return { count: 0, resetAt: null };
  return { count: doc.count, resetAt: doc.resetAt };
}

async function clear(key) {
  await collection().deleteOne({ _id: key });
}

async function decrement(key) {
  await collection().updateOne({ _id: key, count: { $gt: 0 } }, { $inc: { count: -1 } });
}

const secondsUntil = (date) => Math.max(1, Math.ceil((date.getTime() - Date.now()) / 1000));

/** Store for express-rate-limit (v8 store interface), so the IP limits are shared by every serverless instance. */
class MongoRateStore {
  constructor(prefix) {
    this.prefix = `rl:${prefix}:`;
    this.localKeys = false; // state lives in the database, not in this process
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    const { count, resetAt } = await hit(this.prefix + key, this.windowMs);
    return { totalHits: count, resetTime: resetAt };
  }

  async decrement(key) {
    await decrement(this.prefix + key);
  }

  async resetKey(key) {
    await clear(this.prefix + key);
  }
}

module.exports = { hit, peek, clear, decrement, secondsUntil, MongoRateStore };
