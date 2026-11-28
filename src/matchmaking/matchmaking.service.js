const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const Queue = require('./queue');
const wallet = require('../services/wallet.service');
const MatchManager = require('../game/matchManager');
const recovery = require('../services/matchRecovery');
const env = require('../config/env');

const FEES = [50, 100, 200, 500, 1000, 2500, 5000];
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

/*
 * Matchmaking with limited seats (ONLINE_MAX_SEATS players in running matches at any time).
 *
 *  - Everybody who wants an online game joins ONE line, first come first served. A player who has just finished a match and
 *    asks again goes to the back, so players who were already waiting always get the next free seats first.
 *  - A group is started when enough players with the same settings are waiting AND enough seats are free.
 *    If the oldest group that has enough players is only waiting for seats, newer groups may not take those seats (no starving).
 *  - While waiting, a player can play a practice game offline ("parked"). When a seat opens, parked players get an OFFER and
 *    have a few seconds to accept; players who are sitting on the waiting screen are simply moved into the match.
 */
class MatchmakingService {
  constructor(io, reconnectGraceMs) {
    this.io = io;
    this.queue = new Queue();
    this.manager = new MatchManager(io, reconnectGraceMs);
    this.manager.onCapacityChange = () => this.pump();
    this.reserving = new Set();
    this.reservedSeats = 0;
    this.offers = new Map();
    this.pumping = false;
    this.pumpAgain = false;
  }

  get totalSeats() { return env.ONLINE_MAX_SEATS; }

  key(settings) {
    return [settings.mode, settings.playerCount, settings.team ? 1 : 0, settings.area, settings.time || 0].join(':');
  }

  availableSeats() {
    return Math.max(0, this.totalSeats - this.manager.activeSeats - this.reservedSeats);
  }

  socketOf(entry) {
    return this.io.sockets.sockets.get(entry.socketId) || null;
  }

  /** What a waiting player needs to know about their place. */
  describe(entry) {
    const required = entry.settings.playerCount;
    const available = this.availableSeats();
    const position = this.queue.position(entry.userId);
    return {
      position,
      ahead: Math.max(0, position - 1),
      playersFound: this.queue.list(this.key(entry.settings)).length,
      required,
      playersRequired: required,
      availableSeats: available,
      totalSeats: this.totalSeats,
      busy: available < required,          // not enough free seats for this game right now
      parked: Boolean(entry.parked),
      canSwitchToTwoPlayer: required !== 2 && available >= 2
    };
  }

  async join(socket, user, input) {
    const parsed = settingsSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Invalid matchmaking settings', details: parsed.error.flatten() };
    if (this.manager.findForUser(String(user.id))) return { ok: false, error: 'You are already in a match' };
    const settings = parsed.data;
    this.cancel(String(user.id));
    const entry = { userId: String(user.id), username: user.username, avatar: user.avatar, socketId: socket.id, settings, queuedAt: Date.now(), parked: false };
    this.queue.enqueue(this.key(settings), entry);
    socket.data.queueKey = this.key(settings);
    socket.data.userId = String(user.id);
    socket.data.queueSettings = settings;
    const response = { ok: true, ...this.describe(entry), settings };
    socket.emit('matchmaking:joined', response);
    this.emitProgress();
    await this.pump();
    return response;
  }

  cancel(userId) {
    const offer = this.offers.get(String(userId));
    if (offer) offer.finish('declined');
    this.queue.removeUser(String(userId));
  }

  async changeToTwoPlayer(socket, user, input) {
    const parsed = settingsSchema.safeParse({ ...input, playerCount: 2, team: false });
    if (!parsed.success) return { ok: false, error: 'Invalid two-player matchmaking settings' };
    const settings = parsed.data;
    if (this.manager.findForUser(String(user.id))) return { ok: false, error: 'You are already in a match' };
    const previous = this.queue.find(String(user.id));
    const queuedAt = previous ? previous.queuedAt : Date.now(); // switching does not cost you your place in line
    this.cancel(String(user.id));
    const entry = { userId: String(user.id), username: user.username, avatar: user.avatar, socketId: socket.id, settings, queuedAt, parked: false };
    this.queue.enqueue(this.key(settings), entry);
    socket.data.queueKey = this.key(settings);
    socket.data.queueSettings = settings;
    const response = { ok: true, ...this.describe(entry), settings, canSwitchToTwoPlayer: false };
    this.emitProgress();
    await this.pump();
    return response;
  }

  /** The player is waiting but plays a practice game offline meanwhile: keep their place, and ask before pulling them out. */
  park(userId, parked) {
    const entry = this.queue.find(String(userId));
    if (!entry) return { ok: false, error: 'You are not waiting for an online game' };
    entry.parked = Boolean(parked);
    this.emitProgress();
    return { ok: true, ...this.describe(entry) };
  }

  answerOffer(userId, lobbyId, accept) {
    const offer = this.offers.get(String(userId));
    if (!offer || offer.lobbyId !== lobbyId) return { ok: false, error: 'This invitation is no longer valid' };
    offer.finish(accept ? 'accepted' : 'declined');
    return { ok: true };
  }

  /** Tell every waiting player where they stand (position, seats, who is missing). */
  emitProgress() {
    for (const entry of this.queue.all()) {
      const socket = this.socketOf(entry);
      if (socket) socket.emit('matchmaking:progress', this.describe(entry));
    }
  }

  async disconnect(socket) {
    const userId = socket.data.userId;
    if (!userId) return;
    this.cancel(userId);
    this.emitProgress();
    const match = this.manager.findForUser(userId);
    if (match) await this.manager.leave(userId);
  }

  /**
   * Start every group that can start, oldest waiting first. Runs whenever the line or the free seats change.
   * Only one run at a time; a request that arrives meanwhile is picked up by one more pass.
   */
  async pump() {
    if (this.pumping) { this.pumpAgain = true; return; }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        let started = true;
        while (started && !this.manager.shuttingDown) {
          started = false;
          for (const key of this.queue.keysByAge()) {
            const group = this.queue.list(key);
            const need = group[0].settings.playerCount;
            if (group.length < need || this.reserving.has(key)) continue;   // not enough players yet: look at the next group
            if (this.availableSeats() < need) break;                         // enough players but no seats: this group goes first, nobody may jump ahead
            await this.formMatch(key, group[0].settings);
            started = true;
            break;
          }
        }
      } while (this.pumpAgain);
    } finally {
      this.pumping = false;
      this.emitProgress();
    }
  }

  askOffer(entry, lobbyId, settings) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (answer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.offers.delete(entry.userId);
        resolve(answer);
      };
      const timer = setTimeout(() => finish('timeout'), env.LOBBY_OFFER_SECONDS * 1000);
      this.offers.set(entry.userId, { lobbyId, finish });
      this.io.to(entry.socketId).emit('matchmaking:offer', { lobbyId, seconds: env.LOBBY_OFFER_SECONDS, settings, players: settings.playerCount });
    });
  }

  /**
   * A friendly match between two players who invited each other: 2 players, Carrom, NO coins at stake.
   * They leave the public line (if they were in it) and take two seats like any other match.
   */
  async startFriendly(socketA, socketB) {
    if (this.manager.shuttingDown) return { ok: false, error: 'The server is restarting. Please try again in a moment.' };
    const users = [socketA, socketB].map(socket => ({ id: String(socket.data.user.id), username: socket.data.user.username, avatar: socket.data.user.avatar, socketId: socket.id }));
    if (users.some(user => this.manager.findForUser(user.id))) return { ok: false, error: 'One of you is already in a match.' };
    if (this.availableSeats() < 2) return { ok: false, error: 'All online seats are in use right now. Try again in a few minutes.' };
    const settings = { mode: 'carrom', playerCount: 2, team: false, area: 0, friendly: true };
    const entries = users.map(user => ({ userId: user.id, username: user.username, avatar: user.avatar, socketId: user.socketId, settings, queuedAt: Date.now(), parked: false }));
    users.forEach(user => this.cancel(user.id));
    const matchId = randomUUID();
    this.reservedSeats += 2;
    try {
      await recovery.register(matchId, users.map(user => user.id), 0);
      await this.manager.create(settings, entries, 0, matchId);
      return { ok: true };
    } catch (error) {
      await recovery.remove(matchId).catch(() => { });
      return { ok: false, error: error.message || 'Could not start the match.' };
    } finally {
      this.reservedSeats = Math.max(0, this.reservedSeats - 2);
      this.emitProgress();
    }
  }

  async formMatch(key, settings) {
    const need = settings.playerCount;
    const entries = this.queue.take(key, need);
    if (!entries) return;
    this.reservedSeats += need;
    this.reserving.add(key);
    const matchId = randomUUID();
    const fee = FEES[settings.area];
    const debited = [];
    try {
      // 1. players who are playing offline meanwhile are asked first; the seats stay reserved for them for a few seconds
      const parked = entries.filter(entry => entry.parked && this.socketOf(entry));
      if (parked.length) {
        const answers = await Promise.all(parked.map(entry => this.askOffer(entry, matchId, settings)));
        const refused = parked.filter((entry, index) => answers[index] !== 'accepted');
        if (refused.length) {
          refused.forEach((entry) => {
            const socket = this.socketOf(entry);
            if (socket) socket.emit('matchmaking:removed', { reason: answers[parked.indexOf(entry)] === 'timeout' ? 'timeout' : 'declined' });
          });
          const stay = entries.filter(entry => !refused.includes(entry) && this.socketOf(entry));
          stay.forEach((entry) => { entry.parked = false; });
          this.queue.requeue(key, stay);     // everybody else keeps their place in line
          return;
        }
        parked.forEach((entry) => { entry.parked = false; });
      }

      // 2. somebody lost their connection while the lobby was filling: the others go back in line
      const disconnected = entries.filter(entry => !this.socketOf(entry));
      if (disconnected.length) {
        this.queue.requeue(key, entries.filter(entry => !disconnected.includes(entry)));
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
        const playerSocket = this.socketOf(entry);
        if (playerSocket) playerSocket.emit('matchmaking:error', { error: error.message || 'Could not start match' });
      }
    } finally {
      this.reservedSeats = Math.max(0, this.reservedSeats - need);
      this.reserving.delete(key);
    }
  }
}

MatchmakingService.FEES = FEES;
module.exports = MatchmakingService;
