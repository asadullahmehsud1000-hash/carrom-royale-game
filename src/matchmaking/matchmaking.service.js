const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const Queue = require('./queue');
const wallet = require('../services/wallet.service');
const MatchManager = require('../game/matchManager');
const recovery = require('../services/matchRecovery');

const FEES = [50, 100, 200, 500, 1000, 2500, 5000];
const MAX_ACTIVE_SEATS = 8;
const settingsSchema = z.object({
  mode: z.enum(['pool', 'carrom', 'free', 'timed', 'shape']),
  playerCount: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  team: z.boolean().default(false),
  area: z.number().int().min(0).max(FEES.length - 1),
  time: z.number().int().optional()
}).superRefine((settings, ctx) => {
  if (settings.team && settings.playerCount !== 4) ctx.addIssue({ code: 'custom', message: 'Teams require four players', path: ['playerCount'] });
  if (settings.mode === 'timed' && ![120, 180, 300, 420, 600, 900].includes(settings.time)) ctx.addIssue({ code: 'custom', message: 'Choose a supported match duration', path: ['time'] });
});

class MatchmakingService {
  constructor(io, reconnectGraceMs) {
    this.io = io;
    this.queue = new Queue();
    this.manager = new MatchManager(io, reconnectGraceMs);
    this.manager.onCapacityChange = () => this.tryFormQueued();
    this.reserving = new Set();
    this.reservedSeats = 0;
  }

  key(settings) {
    return [settings.mode, settings.playerCount, settings.team ? 1 : 0, settings.area, settings.time || 0].join(':');
  }

  async join(socket, user, input) {
    const parsed = settingsSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Invalid matchmaking settings', details: parsed.error.flatten() };
    if (this.manager.findForUser(String(user.id))) return { ok: false, error: 'You are already in a match' };
    const settings = parsed.data;
    this.queue.removeUser(String(user.id));
    const key = this.key(settings);
    const entry = { userId: String(user.id), username: user.username, avatar: user.avatar, socketId: socket.id, settings, queuedAt: Date.now() };
    const position = this.queue.enqueue(key, entry);
    socket.data.queueKey = key;
    socket.data.userId = String(user.id);
    socket.data.queueSettings = settings;
    const response = { ok: true, position, playersFound: this.queue.list(key).length, required: settings.playerCount, settings, availableSeats: this.availableSeats(), canSwitchToTwoPlayer: settings.playerCount !== 2 && this.availableSeats() >= 2 };
    socket.emit('matchmaking:joined', response);
    this.emitProgress(key, settings);
    await this.formMatch(key, settings);
    return response;
  }

  cancel(userId) {
    this.queue.removeUser(String(userId));
  }

  availableSeats() {
    return Math.max(0, MAX_ACTIVE_SEATS - this.manager.activeSeats - this.reservedSeats);
  }

  async changeToTwoPlayer(socket, user, input) {
    const parsed = settingsSchema.safeParse({ ...input, playerCount: 2, team: false });
    if (!parsed.success) return { ok: false, error: 'Invalid two-player matchmaking settings' };
    const settings = parsed.data;
    if (this.manager.findForUser(String(user.id))) return { ok: false, error: 'You are already in a match' };
    this.queue.removeUser(String(user.id));
    const key = this.key(settings);
    const entry = { userId: String(user.id), username: user.username, avatar: user.avatar, socketId: socket.id, settings, queuedAt: Date.now() };
    const position = this.queue.enqueue(key, entry);
    socket.data.queueKey = key;
    socket.data.queueSettings = settings;
    const response = { ok: true, position, playersFound: this.queue.list(key).length, required: 2, settings, availableSeats: this.availableSeats(), canSwitchToTwoPlayer: false };
    this.emitProgress(key, settings);
    await this.formMatch(key, settings);
    return response;
  }

  emitProgress(key, settings) {
    const waiting = this.queue.list(key);
    const playersRequired = settings?.playerCount || waiting[0]?.settings.playerCount || 0;
    waiting.forEach((entry, index) => {
      this.io.to(entry.socketId).emit('matchmaking:progress', {
        position: index + 1,
        playersFound: waiting.length,
        playersRequired,
        availableSeats: this.availableSeats(),
        requestedPlayers: playersRequired,
        canSwitchToTwoPlayer: playersRequired !== 2 && this.availableSeats() >= 2
      });
    });
  }

  async disconnect(socket) {
    const userId = socket.data.userId;
    if (!userId) return;
    const queueKey = socket.data.queueKey;
    this.cancel(userId);
    if (queueKey) this.emitProgress(queueKey);
    const match = this.manager.findForUser(userId);
    if (match) await this.manager.leave(userId);
  }

  async tryFormQueued() {
    for (const key of this.queue.keys()) {
      const first = this.queue.list(key)[0];
      if (first) await this.formMatch(key, first.settings);
    }
    for (const key of this.queue.keys()) this.emitProgress(key);
  }

  async formMatch(key, settings) {
    if (this.reserving.has(key) || this.manager.shuttingDown) return;
    if (this.availableSeats() < settings.playerCount) return;
    this.reservedSeats += settings.playerCount;
    const entries = this.queue.take(key, settings.playerCount);
    if (!entries) { this.reservedSeats -= settings.playerCount; return; }
    this.reserving.add(key);
    const matchId = randomUUID();
    const fee = FEES[settings.area];
    const debited = [];
    try {
      const disconnected = entries.filter(entry => !this.io.sockets.sockets.has(entry.socketId));
      if (disconnected.length) {
        for (const entry of entries) {
          if (!disconnected.includes(entry)) this.queue.enqueue(key, entry);
          else this.io.to(entry.socketId).emit('matchmaking:error', { error: 'A player disconnected while the lobby was filling. Please queue again.' });
        }
        return;
      }
      // Recorded BEFORE any fee is taken: if this process dies from here on, the sweeper can refund the players.
      await recovery.register(matchId, entries.map(entry => entry.userId), fee);
      for (const entry of entries) {
        await wallet.debit(entry.userId, fee, matchId);
        debited.push(entry.userId);
      }
      await this.manager.create(settings, entries, fee, matchId);
    } catch (error) {
      for (const userId of debited) {
        try { await wallet.refund(userId, fee, matchId); } catch (refundError) { console.error('Matchmaking refund failed:', refundError); }
      }
      await recovery.remove(matchId).catch(() => { });
      for (const entry of entries) {
        const playerSocket = this.io.sockets.sockets.get(entry.socketId);
        if (playerSocket) playerSocket.emit('matchmaking:error', { error: error.message || 'Could not start match' });
      }
    } finally {
      this.reservedSeats = Math.max(0, this.reservedSeats - settings.playerCount);
      this.reserving.delete(key);
      this.emitProgress(key, settings);
      for (const waitingKey of this.queue.keys()) this.emitProgress(waitingKey);
      await this.formMatch(key, settings);
    }
  }
}

MatchmakingService.MAX_ACTIVE_SEATS = MAX_ACTIVE_SEATS;
module.exports = MatchmakingService;
