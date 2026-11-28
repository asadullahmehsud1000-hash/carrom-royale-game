const { authenticateSocket } = require('./authenticatedSocket');
const { registerMatchmakingHandlers } = require('./handlers/matchmaking.handler');
const { registerGameHandlers } = require('./handlers/game.handler');
const { registerChatHandlers } = require('./handlers/chat.handler');
const { registerVoiceHandlers } = require('./handlers/voice.handler');
const { registerFriendsHandlers } = require('./handlers/friends.handler');
const FriendsService = require('../friends/friends.service');
const MatchmakingService = require('../matchmaking/matchmaking.service');
const env = require('../config/env');
const recovery = require('../services/matchRecovery');

function setupSockets(io) {
  const matchmaking = new MatchmakingService(io, env.RECONNECT_GRACE_MS);
  const friends = new FriendsService(io, matchmaking);
  io.use(authenticateSocket);
  recovery.start(matchmaking.manager); // refunds players of matches whose server died, now and every ~30 s
  io.on('connection', async socket => {
    socket.data.userId = socket.data.user.id;
    // Clients that simulate shots themselves (same deterministic physics) do not need the streamed position frames.
    socket.data.localSim = Boolean(socket.handshake.auth && socket.handshake.auth.localSim);
    await matchmaking.manager.reconnect(socket, socket.data.user);
    registerMatchmakingHandlers(socket, matchmaking);
    registerGameHandlers(socket, matchmaking);
    registerChatHandlers(socket, matchmaking);
    registerVoiceHandlers(socket, matchmaking);
    registerFriendsHandlers(socket, friends);
    socket.on('disconnect', () => { friends.disconnect(socket); matchmaking.disconnect(socket); });
  });
  // Public numbers for the "players online now" line (no names, no ids).
  matchmaking.presence = () => {
    const users = new Set();
    for (const socket of io.sockets.sockets.values()) if (socket.data.userId) users.add(String(socket.data.userId));
    let searching = 0;
    for (const key of matchmaking.queue.keys()) searching += matchmaking.queue.list(key).length;
    return { online: users.size, searching, playing: matchmaking.manager.activeSeats };
  };
  return matchmaking;
}

module.exports = { setupSockets };
