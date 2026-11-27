const { randomUUID } = require('node:crypto');
const { Match, DT } = require('./game-core');
const { validateShot } = require('./shotValidator');
const matchService = require('../services/match.service');
const wallet = require('../services/wallet.service');
const recovery = require('../services/matchRecovery');
const { playerProfile } = require('../services/profile.service');
const env = require('../config/env');

const TURN_MS = () => env.TURN_SECONDS * 1000;
const IDLE_MESSAGE = 'The match was ended because nobody was playing. Entry fees were refunded.';

const SEATS = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
const ICON_COUNT = 30;

class MatchManager {
  constructor(io, reconnectGraceMs) {
    this.io = io;
    this.reconnectGraceMs = reconnectGraceMs;
    this.matches = new Map();
    this.byUser = new Map();
    this.activeSeats = 0;
    this.shuttingDown = false;
    // One shared ticker enforces the turn timer of every running match.
    this.turnTicker = setInterval(() => this.tickTurns().catch(error => console.error('Turn timer failed:', error)), 1000);
    this.turnTicker.unref();
  }

  async create(settings, queuedPlayers, fee, id = randomUUID()) {
    const seed = ((Math.random() * 1e9) | 0) || 1;
    const coinStyles = Array.from({ length: 25 }, (_, index) => index);
    for (let i = coinStyles.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [coinStyles[i], coinStyles[j]] = [coinStyles[j], coinStyles[i]];
    }
    const styles = {
      board: Math.floor(Math.random() * 20),
      striker: Math.floor(Math.random() * 10),
      c0: coinStyles[0], c1: coinStyles[1], c2: coinStyles[2], c3: coinStyles[3]
    };
    const usedIcons = new Set();
    const players = queuedPlayers.map((entry, index) => {
      let icon = Number.isInteger(entry.avatar) && entry.avatar >= 0 && entry.avatar < ICON_COUNT ? entry.avatar : -1;
      if (icon < 0 || usedIcons.has(icon)) {
        const available = Array.from({ length: ICON_COUNT }, (_, value) => value).filter(value => !usedIcons.has(value));
        icon = available[Math.floor(Math.random() * available.length)];
      }
      usedIcons.add(icon);
      return ({
      id: entry.userId,
      userId: entry.userId,
      name: entry.username,
      icon,
      seat: SEATS[settings.playerCount][index],
      human: true,
      diff: 0,
      socketId: entry.socketId,
      idx: index
      });
    });
    await Promise.all(players.map(async player => { player.profile = await playerProfile(player.userId); }));
    const match = {
      id,
      room: `match:${id}`,
      mode: settings.mode,
      area: settings.area,
      fee,
      seed,
      team: settings.team,
      playerCount: settings.playerCount,
      styles,
      players,
      startedAt: new Date(),
      busy: false,
      finished: false,
      disconnectTimers: new Map(),
      turnDeadline: Date.now() + (env.TURN_SECONDS + env.FIRST_TURN_EXTRA_SECONDS) * 1000, // when the current turn runs out (server clock)
      missed: new Map(),        // userId -> consecutive turns that ran out
      idleStreak: 0,            // turns that ran out in a row, whoever's they were, with no shot in between
      idleWarningUntil: 0,      // > 0 while the "is anybody there?" countdown runs
      game: new Match({ mode: settings.mode, team: settings.team, time: settings.time, players, seed })
    };
    this.matches.set(id, match);
    for (const player of players) this.byUser.set(player.userId, id);
    try {
      await Promise.all(players.map(player => this.io.in(player.socketId).socketsJoin(match.room)));
      // Sockets that simulate locally also join a sub-room, so position frames can skip them.
      const local = players.filter(player => this.isLocalSim(player.socketId));
      await Promise.all(local.map(player => this.io.in(player.socketId).socketsJoin(match.room + ':local')));
      match.needFrames = local.length < players.length;
    } catch (error) {
      this.matches.delete(id);
      for (const player of players) this.byUser.delete(player.userId);
      throw error;
    }
    this.activeSeats += players.length;
    match.activeSeatCounted = true;
    match.timer = settings.mode === 'timed' ? setInterval(() => this.tickTimer(match), 1000) : null;
    this.io.to(match.room).emit('game:started', this.snapshot(match));
    return match;
  }

  isLocalSim(socketId) {
    const socket = this.io.sockets.sockets.get(socketId);
    return Boolean(socket && socket.data.localSim);
  }

  findForUser(userId) {
    const id = this.byUser.get(String(userId));
    return id ? this.matches.get(id) : null;
  }

  snapshot(match) {
    const game = match.game;
    return {
      matchId: match.id,
      seed: match.seed,
      mode: match.mode,
      area: match.area,
      team: match.team,
      playerCount: match.playerCount,
      fee: match.fee,
      styles: match.styles,
      players: match.players.map(player => ({ userId: player.userId, name: player.name, avatar: player.icon, profile: player.profile, seat: player.seat, score: game.potCount(game.players[player.idx]), connected: Boolean(player.socketId) })),
      board: game.world.b.map(body => ({ ...body })),
      scores: game.players.map(player => player.score),
      potted: game.potted.map(pieces => pieces.length),
      turn: game.cur.idx,
      turnUserId: match.players[game.cur.idx].userId,
      slide: game.slide,
      queen: { state: game.queen.state, by: game.queen.by },
      shape: game.shape,
      timed: game.timed,
      timeLeft: game.timed ? Math.max(0, game.timeLeft) : null,
      frame: game.frame,
      cleared: game.cleared,
      lost: game.lost,
      shots: game.shots,
      shotsLeft: game.frames ? game.shotsLeft : null,
      moving: match.busy,
      over: game.over,
      winner: game.winner,
      turnDeadline: match.turnDeadline,
      turnMs: TURN_MS(),
      serverNow: Date.now(),
      idleWarningUntil: match.idleWarningUntil || 0
    };
  }

  async submitShot(userId, socketId, data) {
    const match = this.findForUser(userId);
    if (!match || match.finished) return { ok: false, error: 'You are not in an active match' };
    const validation = validateShot(data, match, String(userId));
    if (!validation.ok) return validation;
    const currentPlayer = match.players[match.game.cur.idx];
    if (!currentPlayer || currentPlayer.socketId !== socketId) return { ok: false, error: 'This connection is no longer active for your player' };
    match.busy = true;
    this.noteShot(match, String(userId));
    const shot = validation.shot;
    match.game.placeStriker(shot.slide);
    match.game.fire(shot.dx, shot.dy, shot.power);
    this.io.to(match.room).emit('game:shot', { userId: String(userId), dx: shot.dx, dy: shot.dy, power: shot.power, slide: shot.slide });
    match.simAccumulator = 0;
    match.simLastAt = performance.now();
    match.lastFrameAt = 0;
    match.sentPhysicsEvents = 0;
    match.simulationTimer = setInterval(() => this.advance(match), 1000 / 60);
    return { ok: true };
  }

  emitFrame(match) {
    const world = match.game.world;
    match.lastFrameAt = performance.now();
    if (!match.needFrames) { match.sentPhysicsEvents = world.ev.length; return; } // everyone simulates locally
    const events = world.ev.slice(match.sentPhysicsEvents).map(event => ({
      t: event.t, v: event.v, k: event.k, p: event.p, id: event.o && event.o.id
    }));
    match.sentPhysicsEvents = world.ev.length;
    this.io.to(match.room).except(match.room + ':local').emit('game:frame', {
      matchId: match.id,
      serverTime: Date.now(),
      board: world.b.map(body => ({ id: body.id, x: body.x, y: body.y, vx: body.vx, vy: body.vy, alive: body.alive })),
      events
    });
  }

  async advance(match) {
    if (!match.busy || match.finished) return;
    try {
      const now = performance.now();
      match.simAccumulator += Math.min(0.1, (now - match.simLastAt) / 1000);
      match.simLastAt = now;
      let steps = 0;
      while (match.simAccumulator >= DT && steps < 40) {
        match.game.world.step();
        match.simAccumulator -= DT;
        steps += 1;
      }
      if (now - match.lastFrameAt >= 50) this.emitFrame(match);
      if (match.game.world.moving()) return;

      clearInterval(match.simulationTimer);
      this.emitFrame(match);
      const result = match.game.afterRest();
      match.busy = false;
      match.turnDeadline = Date.now() + TURN_MS(); // a fresh turn (or an extra turn) starts now
      if (!match.game.over && match.game.timed && match.game.timeLeft <= 0) match.game.finishByTime();
      this.io.to(match.room).emit('game:state', { ...this.snapshot(match), messages: result.msgs, foul: result.foul });
      if (match.game.over) await this.finish(match, match.game.timed && match.game.timeLeft <= 0 ? 'time' : 'rules');
    } catch (error) {
      clearInterval(match.simulationTimer);
      match.busy = false;
      console.error('Realtime shot simulation failed:', error);
      this.io.to(match.room).emit('game:error', { error: 'Shot simulation stopped unexpectedly' });
    }
  }

  async tickTimer(match) {
    if (match.finished || !match.game.timed) return;
    match.game.timeLeft = Math.max(0, match.game.timeLeft - 1);
    this.io.to(match.room).emit('game:clock', { timeLeft: match.game.timeLeft });
    if (match.game.timeLeft === 0 && !match.busy) await this.finishByTime(match);
  }

  async finishByTime(match) {
    if (match.finished) return;
    match.game.finishByTime();
    await this.finish(match, 'time');
  }

  async finish(match, reason) {
    if (match.finished) return;
    match.finished = true;
    clearInterval(match.timer);
    clearInterval(match.simulationTimer);
    for (const timer of match.disconnectTimers.values()) clearTimeout(timer);
    const winner = match.game.winner >= 0 ? match.players.filter(player => match.game.isWinner(match.game.players[player.idx])) : [];
    try {
      // If a sweeper already refunded this match (its server looked dead), a prize must not be paid on top of the refund.
      if (!(await recovery.stillActive(match.id))) throw new Error('Match was already refunded after a server interruption');
      const payout = await matchService.saveFinishedMatch(match, winner);
      await recovery.remove(match.id);
      this.io.to(match.room).emit('game:finished', { ...this.snapshot(match), reason, winnerIds: winner.map(player => player.userId), prizePerWinner: payout.awards, prizePool: payout.pool });
    } catch (error) {
      console.error('Could not save finished match:', error);
      this.io.to(match.room).emit('game:finished', { ...this.snapshot(match), reason, winnerIds: winner.map(player => player.userId), persistenceError: true });
    }
    for (const player of match.players) this.byUser.delete(player.userId);
    this.matches.delete(match.id);
    if (match.activeSeatCounted) { this.activeSeats = Math.max(0, this.activeSeats - match.players.length); match.activeSeatCounted = false; }
    if (this.onCapacityChange) await this.onCapacityChange();
  }

  async leave(userId) {
    const match = this.findForUser(String(userId));
    if (!match || match.finished) return;
    const player = match.players.find(item => item.userId === String(userId));
    if (!player || !player.socketId) return;
    player.socketId = null;
    this.io.to(match.room).emit('game:playerDisconnected', { userId: player.userId, reconnectGraceMs: this.reconnectGraceMs });
    const timer = setTimeout(async () => {
      if (match.finished || player.socketId) return;
      if (match.players.every(item => !item.socketId)) { await this.abort(match, IDLE_MESSAGE); return; }
      const winner = match.players.find(item => item.userId !== player.userId);
      match.game.winner = winner ? winner.idx : -1;
      match.game.over = true;
      await this.finish(match, 'disconnect');
    }, this.reconnectGraceMs);
    match.disconnectTimers.set(player.userId, timer);
  }

  async reconnect(socket, user) {
    const match = this.findForUser(String(user.id));
    if (!match || match.finished) return false;
    const player = match.players.find(item => item.userId === String(user.id));
    if (!player) return false;
    const timer = match.disconnectTimers.get(player.userId);
    if (timer) clearTimeout(timer);
    match.disconnectTimers.delete(player.userId);
    player.socketId = socket.id;
    await socket.join(match.room);
    if (socket.data.localSim) await socket.join(match.room + ':local'); else match.needFrames = true;
    socket.emit('game:reconnected', this.snapshot(match));
    this.io.to(match.room).emit('game:playerReconnected', { userId: player.userId });
    return true;
  }

  async abort(match, reason) {
    if (match.finished) return;
    match.finished = true;
    clearInterval(match.timer);
    clearInterval(match.simulationTimer);
    for (const timer of match.disconnectTimers.values()) clearTimeout(timer);
    for (const player of match.players) {
      try { await wallet.refund(player.userId, match.fee, match.id); } catch (error) { console.error('Entry refund failed:', error); }
      this.byUser.delete(player.userId);
    }
    await recovery.remove(match.id).catch(error => console.error('Could not clear the active-match record:', error));
    this.io.to(match.room).emit('game:cancelled', { reason });
    this.matches.delete(match.id);
    if (match.activeSeatCounted) { this.activeSeats = Math.max(0, this.activeSeats - match.players.length); match.activeSeatCounted = false; }
    if (this.onCapacityChange && !this.shuttingDown) await this.onCapacityChange();
  }

  /* ---------- turn timer, idle warning, forfeits ---------- */

  async tickTurns() {
    const now = Date.now();
    for (const match of [...this.matches.values()]) {
      if (match.finished || match.game.over || match.busy) continue; // the clock is paused while a shot is rolling
      if (match.idleWarningUntil) {
        if (now >= match.idleWarningUntil) await this.abort(match, IDLE_MESSAGE); // nobody reacted: end it, refund everyone
        continue;
      }
      if (now >= match.turnDeadline) await this.timeoutTurn(match);
    }
  }

  /** The player on turn did not play in time: the turn passes on. */
  async timeoutTurn(match) {
    const player = match.players[match.game.cur.idx];
    const missed = (match.missed.get(player.userId) || 0) + 1;
    match.missed.set(player.userId, missed);
    match.idleStreak += 1;
    const result = match.game.skipTurn();
    match.turnDeadline = Date.now() + TURN_MS();
    this.io.to(match.room).emit('game:state', { ...this.snapshot(match), messages: result.msgs, foul: false });
    console.warn(JSON.stringify({ turn: 'timeout', matchId: match.id, missed, idleStreak: match.idleStreak }));
    if (missed >= env.MISSED_TURNS_FORFEIT) { await this.forfeit(match, player, 'missed-turns'); return; } // one player keeps not playing while the others do
    if (match.idleStreak >= match.players.length) this.startIdleWarning(match); // everybody timed out in a row: has everyone left?
  }

  async forfeit(match, player, reason) {
    if (match.finished) return;
    const winner = match.players.find(item => item.userId !== player.userId);
    match.game.winner = winner ? winner.idx : -1;
    match.game.over = true;
    await this.finish(match, reason);
  }

  startIdleWarning(match) {
    match.idleWarningUntil = Date.now() + env.IDLE_WARNING_SECONDS * 1000;
    this.io.to(match.room).emit('game:idleWarning', { until: match.idleWarningUntil, serverNow: Date.now(), seconds: env.IDLE_WARNING_SECONDS });
  }

  /** Somebody did something (tap, aim, chat, shot): cancel the warning and start the turn clock afresh. */
  clearIdleWarning(match) {
    if (!match.idleWarningUntil) return false;
    match.idleWarningUntil = 0;
    match.idleStreak = 0;
    match.turnDeadline = Date.now() + TURN_MS();
    this.io.to(match.room).emit('game:idleCleared', {});
    this.io.to(match.room).emit('game:state', { ...this.snapshot(match), messages: [], foul: false });
    return true;
  }

  noteActivity(userId) {
    const match = this.findForUser(String(userId));
    if (match && !match.finished) this.clearIdleWarning(match);
  }

  /** A real shot: the shooter is clearly there, and the idle counters start over. */
  noteShot(match, userId) {
    match.missed.set(userId, 0);
    match.idleStreak = 0;
    this.clearIdleWarning(match);
  }

  /** Graceful shutdown: end every running match and refund its players now (a hard crash is covered by the sweeper). */
  async abortAll(reason) {
    this.shuttingDown = true;
    await Promise.all([...this.matches.values()].map(match => this.abort(match, reason).catch(error => console.error('Abort failed:', error))));
  }
}

module.exports = MatchManager;
