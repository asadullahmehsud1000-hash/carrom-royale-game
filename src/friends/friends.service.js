const crypto = require('node:crypto');
const User = require('../models/User');
const InviteCode = require('../models/InviteCode');
const { hit, peek, clear, secondsUntil } = require('../services/rateStore');
const env = require('../config/env');

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const WINDOW_MS = 3 * 60 * 1000;     // no limit lasts longer than 3 minutes
const MAX_WRONG_CODES = 5;           // wrong invitation codes per player per window

/*
 * Friend invitations. Two ways to get a friendly match with a specific person:
 *   1. invite by username: the friend must be online (connected to the game server) and gets the invitation at once;
 *   2. invitation code: you make a random 6-digit code (valid INVITE_CODE_MINUTES), your friend types it in, and you are asked to accept.
 * A friendly match is 2 players, Carrom, with NO coins at stake (so it cannot be used to move coins between accounts).
 * Invitations live in memory only: they are short (INVITE_SECONDS) and are dropped when either player disconnects.
 */
class FriendsService {
  constructor(io, matchmaking) {
    this.io = io;
    this.matchmaking = matchmaking;
    this.invites = new Map();   // inviteId -> { id, fromId, toId, via, codeId, timer }
    this.sent = new Map();      // key -> [timestamps] (rate limit of invitations / codes made)
  }

  socketOf(userId) {
    for (const socket of this.io.sockets.sockets.values()) if (socket.data.userId && String(socket.data.userId) === String(userId)) return socket;
    return null;
  }

  limited(map, key, limit) {
    const now = Date.now();
    const list = (map.get(key) || []).filter(t => now - t < WINDOW_MS);
    if (list.length >= limit) { map.set(key, list); return Math.ceil((list[0] + WINDOW_MS - now) / 1000); }
    list.push(now); map.set(key, list);
    return 0;
  }

  incoming(userId) { return [...this.invites.values()].find(i => i.toId === String(userId)); }
  outgoing(userId) { return [...this.invites.values()].find(i => i.fromId === String(userId)); }

  /** Checks shared by both ways of inviting. Returns an error object or null. */
  busyReason(meSocket, targetSocket) {
    const me = String(meSocket.data.userId), them = String(targetSocket.data.userId);
    if (this.matchmaking.manager.findForUser(me)) return { code: 'in_match', error: 'You are already in a match.' };
    if (this.matchmaking.manager.findForUser(them)) return { code: 'busy', error: 'That player is in a match right now. Try again in a few minutes.' };
    if (this.incoming(them)) return { code: 'busy', error: 'That player already has an invitation to answer. Try again in a moment.' };
    if (this.matchmaking.availableSeats() < 2) return { code: 'seats', error: 'All online seats are in use right now. Try again in a few minutes.' };
    return null;
  }

  create(fromSocket, toSocket, via, codeId) {
    const id = crypto.randomUUID();
    const invite = { id, fromId: String(fromSocket.data.userId), toId: String(toSocket.data.userId), via, codeId: codeId || null, timer: null };
    invite.timer = setTimeout(() => this.expire(id), env.INVITE_SECONDS * 1000);
    this.invites.set(id, invite);
    toSocket.emit('friend:invited', { inviteId: id, via, seconds: env.INVITE_SECONDS, from: { username: fromSocket.data.user.username, avatar: fromSocket.data.user.avatar } });
    return invite;
  }

  drop(invite) {
    clearTimeout(invite.timer);
    this.invites.delete(invite.id);
  }

  expire(id) {
    const invite = this.invites.get(id);
    if (!invite) return;
    this.drop(invite);
    for (const userId of [invite.fromId, invite.toId]) { const s = this.socketOf(userId); if (s) s.emit('friend:expired', { inviteId: id }); }
  }

  /** Invite a friend by username. */
  async invite(socket, rawUsername) {
    const username = String(rawUsername || '').trim();
    if (!USERNAME_RE.test(username)) return { ok: false, code: 'invalid', error: "Enter your friend's username (3-20 letters, numbers or _)." };
    const wait = this.limited(this.sent, String(socket.data.userId), 5);
    if (wait) return { ok: false, code: 'limited', error: `You sent a lot of invitations. Please wait ${wait} seconds.`, retryAfterSeconds: wait };
    if (this.outgoing(socket.data.userId)) return { ok: false, code: 'busy', error: 'You already have an invitation waiting for an answer.' };

    const target = await User.findOne({ username: username.toLowerCase() }).select('username avatar');
    if (!target) return { ok: false, code: 'not_registered', username };
    if (String(target._id) === String(socket.data.userId)) return { ok: false, code: 'self', error: 'That is your own username.' };
    const targetSocket = this.socketOf(target._id);
    if (!targetSocket) return { ok: false, code: 'offline', username: target.username, error: `${target.username} is not online right now. Ask them to open ONLINE in the game, or share an invitation code instead.` };
    const busy = this.busyReason(socket, targetSocket);
    if (busy) return { ok: false, ...busy };
    const invite = this.create(socket, targetSocket, 'username');
    return { ok: true, inviteId: invite.id, username: target.username, seconds: env.INVITE_SECONDS };
  }

  /** A fresh random code, valid INVITE_CODE_MINUTES. One active code per player. */
  async createCode(socket) {
    const wait = this.limited(this.sent, 'code:' + socket.data.userId, 5);
    if (wait) return { ok: false, code: 'limited', error: `You made several codes. Please wait ${wait} seconds.`, retryAfterSeconds: wait };
    await InviteCode.deleteMany({ ownerId: socket.data.userId });
    const expiresAt = new Date(Date.now() + env.INVITE_CODE_MINUTES * 60 * 1000);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      try {
        await InviteCode.create({ code, ownerId: socket.data.userId, expiresAt });
        return { ok: true, code, expiresAt: expiresAt.getTime(), serverNow: Date.now(), minutes: env.INVITE_CODE_MINUTES };
      } catch (error) { if (error.code !== 11000) throw error; }  // that code is taken: draw another
    }
    return { ok: false, error: 'Could not make a code. Please try again.' };
  }

  /** The friend types the code: the code's owner is asked to accept. */
  async redeem(socket, rawCode) {
    const code = String(rawCode || '').replace(/\D/g, '');
    const failKey = 'invite:wrong:' + socket.data.userId;
    const state = await peek(failKey);
    if (state.count >= MAX_WRONG_CODES) {
      const wait = secondsUntil(state.resetAt);
      return { ok: false, code: 'limited', error: `Too many wrong codes. Please try again in ${wait} seconds.`, retryAfterSeconds: wait };
    }
    const doc = code.length === 6 ? await InviteCode.findOne({ code, expiresAt: { $gt: new Date() } }) : null;
    if (!doc) { await hit(failKey, WINDOW_MS); return { ok: false, code: 'invalid', error: 'That code is wrong or has expired.' }; }
    if (String(doc.ownerId) === String(socket.data.userId)) return { ok: false, code: 'self', error: 'That is your own code. Give it to your friend.' };
    if (this.outgoing(socket.data.userId)) return { ok: false, code: 'busy', error: 'You already have an invitation waiting for an answer.' };
    const owner = await User.findById(doc.ownerId).select('username');
    const ownerSocket = owner && this.socketOf(owner._id);
    if (!ownerSocket) return { ok: false, code: 'offline', error: 'The player who made this code is not online right now.' };
    const busy = this.busyReason(socket, ownerSocket);
    if (busy) return { ok: false, ...busy };
    await clear(failKey);
    const invite = this.create(socket, ownerSocket, 'code', String(doc._id));
    return { ok: true, inviteId: invite.id, username: owner.username, seconds: env.INVITE_SECONDS };
  }

  /** The invited player answers. */
  async answer(socket, inviteId, accept) {
    const invite = this.invites.get(String(inviteId));
    if (!invite || invite.toId !== String(socket.data.userId)) return { ok: false, error: 'This invitation is no longer valid.' };
    this.drop(invite);
    const fromSocket = this.socketOf(invite.fromId);
    if (!accept) {
      if (fromSocket) fromSocket.emit('friend:declined', { inviteId: invite.id, username: socket.data.user.username });
      return { ok: true };
    }
    if (!fromSocket) return { ok: false, error: 'Your friend left. Try again later.' };
    const started = await this.matchmaking.startFriendly(fromSocket, socket);
    if (!started.ok) {
      fromSocket.emit('friend:error', { error: started.error });
      return started;
    }
    if (invite.codeId) await InviteCode.deleteOne({ _id: invite.codeId }).catch(() => { });
    return { ok: true };
  }

  /** The sender takes the invitation back. */
  cancel(socket, inviteId) {
    const invite = this.invites.get(String(inviteId));
    if (!invite || invite.fromId !== String(socket.data.userId)) return { ok: false };
    this.drop(invite);
    const to = this.socketOf(invite.toId);
    if (to) to.emit('friend:expired', { inviteId: invite.id });
    return { ok: true };
  }

  disconnect(socket) {
    const userId = String(socket.data.userId || '');
    for (const invite of [...this.invites.values()]) {
      if (invite.fromId !== userId && invite.toId !== userId) continue;
      this.drop(invite);
      const other = this.socketOf(invite.fromId === userId ? invite.toId : invite.fromId);
      if (other) other.emit('friend:expired', { inviteId: invite.id });
    }
  }
}

module.exports = FriendsService;
