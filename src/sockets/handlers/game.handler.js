const { z } = require('zod');

// Live aiming: while it is your turn, your striker position and aim are shown to the other players ("X is aiming...").
const aimSchema = z.object({
  slide: z.number().finite().min(-40).max(40),
  dx: z.number().finite().min(-1).max(1).optional(),
  dy: z.number().finite().min(-1).max(1).optional(),
  power: z.number().finite().min(0).max(1).optional()
}).strict();

function registerGameHandlers(socket, matchmaking) {
  let lastAimAt = 0;
  socket.on('game:aim', input => {
    const now = Date.now();
    if (now - lastAimAt < 60) return; // at most ~16 updates a second
    const parsed = aimSchema.safeParse(input);
    if (!parsed.success) return;
    const userId = String(socket.data.user.id);
    const match = matchmaking.manager.findForUser(userId);
    if (!match || match.finished || match.busy || match.game.over) return;
    const current = match.players[match.game.cur.idx];
    if (!current || current.userId !== userId) return; // only the player whose turn it is
    lastAimAt = now;
    matchmaking.manager.noteActivity(userId); // somebody is moving their striker: the idle warning (if any) is over
    socket.to(match.room).volatile.emit('game:aim', { userId, ...parsed.data });
  });

  // "I'm still here": cancels the idle warning
  socket.on('game:here', () => { matchmaking.manager.noteActivity(socket.data.user.id); });

  socket.on('presence:ping', (_sent, acknowledge) => { if (typeof acknowledge === 'function') acknowledge(); }); // lets the game measure its connection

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
