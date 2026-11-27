const { z } = require('zod');
const { CHAT_IDS } = require('../../game/chatMessages');

const schema = z.object({ id: z.enum(CHAT_IDS) }).strict(); // only a preset id, nothing else is accepted
const MIN_GAP_MS = 1200;      // at most one message every 1.2 s per player
const MAX_PER_MATCH = 40;     // and a cap per match

function registerChatHandlers(socket, matchmaking) {
  let lastAt = 0;
  socket.on('chat:send', (input, acknowledge) => {
    const reply = (result) => { if (typeof acknowledge === 'function') acknowledge(result); };
    const parsed = schema.safeParse(input);
    if (!parsed.success) return reply({ ok: false, error: 'Unknown message' });

    const userId = String(socket.data.user.id);
    const match = matchmaking.manager.findForUser(userId); // chat only exists inside a running match, between its players
    if (!match || match.finished) return reply({ ok: false, error: 'You are not in an active match' });

    const now = Date.now();
    if (now - lastAt < MIN_GAP_MS) return reply({ ok: false, error: 'Slow down a little' });
    match.chatCounts = match.chatCounts || new Map();
    const count = (match.chatCounts.get(userId) || 0) + 1;
    if (count > MAX_PER_MATCH) return reply({ ok: false, error: 'Chat limit reached for this match' });

    lastAt = now;
    matchmaking.manager.noteActivity(userId);
    match.chatCounts.set(userId, count);
    socket.to(match.room).emit('chat:message', { userId, id: parsed.data.id, at: now }); // to the other players; the sender shows its own
    reply({ ok: true });
  });
}

module.exports = { registerChatHandlers };
