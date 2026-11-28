const { z } = require('zod');

/*
 * Voice messages: short recorded clips relayed between the two players of a match. The server never stores or decodes
 * the audio - it is just bytes it passes on, capped in size and count. Works only where the browser allowed the
 * microphone (in practice: the Astrocade mobile app, not its desktop web editor), which the client checks itself.
 */
const MAX_PER_SIDE = 5;          // voice messages each player may send in one match
const MAX_BYTES = 120 * 1024;    // a few seconds of compressed audio; well above what 5s of opus needs
const MIN_GAP_MS = 2000;         // no sending back-to-back

const sendSchema = z.object({
  mime: z.string().min(1).max(60),
  data: z.string().min(1) // base64-encoded audio bytes
}).strict();

function registerVoiceHandlers(socket, matchmaking) {
  let lastAt = 0;

  socket.on('voice:send', (input, acknowledge) => {
    const reply = (result) => { if (typeof acknowledge === 'function') acknowledge(result); };
    const parsed = sendSchema.safeParse(input);
    if (!parsed.success) return reply({ ok: false, error: 'Invalid voice message' });

    const userId = String(socket.data.user.id);
    const match = matchmaking.manager.findForUser(userId);
    if (!match || match.finished) return reply({ ok: false, error: 'You are not in an active match' });

    const now = Date.now();
    if (now - lastAt < MIN_GAP_MS) return reply({ ok: false, error: 'Please wait a moment before sending another voice message' });

    match.voiceCounts = match.voiceCounts || new Map();
    const sent = match.voiceCounts.get(userId) || 0;
    if (sent >= MAX_PER_SIDE) return reply({ ok: false, error: 'You have used all ' + MAX_PER_SIDE + ' of your voice messages for this match', code: 'limit' });

    // base64 is ~4/3 the raw size; reject oversized clips before doing any heavier work
    const approxBytes = Math.floor(parsed.data.data.length * 3 / 4);
    if (approxBytes > MAX_BYTES) return reply({ ok: false, error: 'That recording is too long' });

    lastAt = now;
    matchmaking.manager.noteActivity(userId);
    match.voiceCounts.set(userId, sent + 1);
    const left = MAX_PER_SIDE - (sent + 1);
    socket.to(match.room).emit('voice:message', { userId, mime: parsed.data.mime, data: parsed.data.data, at: now });
    reply({ ok: true, left });
  });
}

module.exports = { registerVoiceHandlers, MAX_PER_SIDE, MAX_BYTES };
