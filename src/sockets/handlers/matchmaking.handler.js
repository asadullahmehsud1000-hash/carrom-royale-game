function registerMatchmakingHandlers(socket, matchmaking) {
  socket.on('matchmaking:join', async (input, acknowledge) => {
    const result = await matchmaking.join(socket, socket.data.user, input);
    if (typeof acknowledge === 'function') acknowledge(result);
  });

  socket.on('matchmaking:cancel', () => {
    matchmaking.cancel(socket.data.user.id);
    socket.emit('matchmaking:cancelled');
    matchmaking.emitProgress();
    socket.data.queueKey = null;
    socket.data.queueSettings = null;
  });

  socket.on('matchmaking:switch-to-two', async (acknowledge) => {
    const result = await matchmaking.changeToTwoPlayer(socket, socket.data.user, socket.data.queueSettings || {});
    if (typeof acknowledge === 'function') acknowledge(result);
  });

  // The player plays a practice game offline while waiting for a seat (parked), or comes back to the waiting screen.
  socket.on('matchmaking:park', (parked, acknowledge) => {
    const result = matchmaking.park(socket.data.user.id, parked !== false);
    if (typeof acknowledge === 'function') acknowledge(result);
  });

  // Answer to "a seat is free, join now?"
  socket.on('matchmaking:answer', (input, acknowledge) => {
    const lobbyId = input && typeof input.lobbyId === 'string' ? input.lobbyId : '';
    const result = matchmaking.answerOffer(socket.data.user.id, lobbyId, Boolean(input && input.accept));
    if (typeof acknowledge === 'function') acknowledge(result);
  });
}

module.exports = { registerMatchmakingHandlers };
