const { z } = require('zod');
const { SLIDE } = require('./game-core');

const shotSchema = z.object({
  dx: z.number().finite().min(-1).max(1),
  dy: z.number().finite().min(-1).max(1),
  power: z.number().finite().min(0.05).max(1),
  slide: z.number().finite().min(-SLIDE).max(SLIDE).optional()
}).refine(value => Math.hypot(value.dx, value.dy) > 0.01, 'Shot direction cannot be zero');

function validateShot(data, match, userId) {
  const parsed = shotSchema.safeParse(data);
  if (!parsed.success) return { ok: false, error: 'Invalid shot input' };
  const player = match.game.cur;
  const matchPlayer = match.players[player.idx];
  if (!matchPlayer || matchPlayer.userId !== userId) return { ok: false, error: 'It is not your turn' };
  if (!matchPlayer.socketId) return { ok: false, error: 'Your connection is not active in this match' };
  if (match.busy || match.game.over) return { ok: false, error: 'The match is not accepting a shot right now' };
  const shot = parsed.data;
  const slide = shot.slide == null ? match.game.slide : shot.slide;
  if (!match.game.slotFree(player.seat, slide)) return { ok: false, error: 'Move the striker to a clear position' };
  return { ok: true, shot: { ...shot, slide } };
}

module.exports = { validateShot };
