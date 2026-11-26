function registerMatchmakingHandlers(socket, matchmaking) {
  socket.on('matchmaking:join', async (input, acknowledge) => {
    const result = await matchmaking.join(socket, socket.data.user, input);
    if (typeof acknowledge === 'function') acknowledge(result);
  });

  socket.on('matchmaking:cancel', () => {
    const queueKey = socket.data.queueKey;
    matchmaking.cancel(socket.data.user.id);
    socket.emit('matchmaking:cancelled');
    if (queueKey) matchmaking.emitProgress(queueKey);
    socket.data.queueKey = null;
    socket.data.queueSettings = null;
  });

  socket.on('matchmaking:switch-to-two', async (acknowledge) => {
    const result = await matchmaking.changeToTwoPlayer(socket, socket.data.user, socket.data.queueSettings || {});
    if (typeof acknowledge === 'function') acknowledge(result);
  });
}

module.exports = { registerMatchmakingHandlers };
