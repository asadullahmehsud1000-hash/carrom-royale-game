/*
 * Waiting players, grouped by match settings ("key"). Every entry has queuedAt, so the groups can also be read in
 * first-come-first-served order across all settings (see keysByAge / all / position).
 */
class MatchmakingQueue {
  constructor() { this.queues = new Map(); }

  enqueue(key, entry) {
    const queue = this.queues.get(key) || [];
    if (queue.some(item => item.userId === entry.userId)) return queue.length;
    queue.push(entry);
    this.queues.set(key, queue);
    return queue.length;
  }

  /** Put players back (e.g. after an offer round) without losing their place in line. */
  requeue(key, entries) {
    const queue = this.queues.get(key) || [];
    for (const entry of entries) if (!queue.some(item => item.userId === entry.userId)) queue.push(entry);
    queue.sort((a, b) => a.queuedAt - b.queuedAt);
    if (queue.length) this.queues.set(key, queue);
  }

  removeUser(userId) {
    for (const [key, queue] of this.queues) {
      const next = queue.filter(item => item.userId !== userId);
      if (next.length) this.queues.set(key, next);
      else this.queues.delete(key);
    }
  }

  take(key, count) {
    const queue = this.queues.get(key) || [];
    if (queue.length < count) return null;
    const players = queue.splice(0, count);
    if (queue.length) this.queues.set(key, queue);
    else this.queues.delete(key);
    return players;
  }

  find(userId) {
    for (const queue of this.queues.values()) {
      const entry = queue.find(item => item.userId === userId);
      if (entry) return entry;
    }
    return null;
  }

  list(key) { return (this.queues.get(key) || []).slice(); }
  keys() { return Array.from(this.queues.keys()); }

  /** Settings keys, the one with the longest-waiting player first. */
  keysByAge() { return this.keys().sort((a, b) => this.queues.get(a)[0].queuedAt - this.queues.get(b)[0].queuedAt); }

  /** Everyone waiting, longest wait first. */
  all() { return [].concat(...this.queues.values()).sort((a, b) => a.queuedAt - b.queuedAt); }

  /** 1-based place in the whole line (0 if not waiting). */
  position(userId) { return this.all().findIndex(item => item.userId === userId) + 1; }
}

module.exports = MatchmakingQueue;
