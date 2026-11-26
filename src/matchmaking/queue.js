class MatchmakingQueue {
  constructor() { this.queues = new Map(); }

  enqueue(key, entry) {
    const queue = this.queues.get(key) || [];
    if (queue.some(item => item.userId === entry.userId)) return queue.length;
    queue.push(entry);
    this.queues.set(key, queue);
    return queue.length;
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

  list(key) { return (this.queues.get(key) || []).slice(); }
  keys() { return Array.from(this.queues.keys()); }
}

module.exports = MatchmakingQueue;
