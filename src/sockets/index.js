const { authenticateSocket } = require('./authenticatedSocket');
const { registerMatchmakingHandlers } = require('./handlers/matchmaking.handler');
const { registerGameHandlers } = require('./handlers/game.handler');
const MatchmakingService = require('../matchmaking/matchmaking.service');
const env = require('../config/env');

function setupSockets(io) {
  const matchmaking = new MatchmakingService(io, env.RECONNECT_GRACE_MS);
  io.use(authenticateSocket);
  io.on('connection', async socket => {
    socket.data.userId = socket.data.user.id;
    await matchmaking.manager.reconnect(socket, socket.data.user);
    registerMatchmakingHandlers(socket, matchmaking);
    registerGameHandlers(socket, matchmaking);
    socket.on('disconnect', () => matchmaking.disconnect(socket));
  });
  return matchmaking;
}

module.exports = { setupSockets };
