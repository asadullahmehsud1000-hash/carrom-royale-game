function registerGameHandlers(socket, matchmaking) {
  socket.on('game:shot', async (input, acknowledge) => {
    const result = await matchmaking.manager.submitShot(socket.data.user.id, socket.id, input);
    if (!result.ok) socket.emit('game:shotRejected', { error: result.error });
    if (typeof acknowledge === 'function') acknowledge(result);
  });

  socket.on('game:leave', async (acknowledge) => {
    await matchmaking.manager.leave(socket.data.user.id);
    if (typeof acknowledge === 'function') acknowledge({ ok: true });
  });
}

module.exports = { registerGameHandlers };
