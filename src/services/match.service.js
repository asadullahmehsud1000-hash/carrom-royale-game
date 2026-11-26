const MatchRecord = require('../models/MatchRecord');
const wallet = require('./wallet.service');

async function saveFinishedMatch(match, winnerPlayers) {
  const room = match.room;
  const pool = match.fee * match.players.length;
  const awards = winnerPlayers.length ? Math.floor(pool / winnerPlayers.length) : 0;
  for (const player of winnerPlayers) await wallet.credit(player.userId, awards, match.id);

  await MatchRecord.create({
    matchId: match.id,
    mode: match.mode,
    playerCount: match.players.length,
    team: match.team,
    area: match.area,
    fee: match.fee,
    players: match.players.map(player => ({ userId: player.userId, username: player.name, seat: player.seat, score: match.game.potCount(match.game.players[player.idx]) })),
    winnerIds: winnerPlayers.map(player => player.userId),
    startedAt: match.startedAt,
    finishedAt: new Date(),
    durationMs: Date.now() - match.startedAt.getTime()
  });
  return { pool, awards };
}

module.exports = { saveFinishedMatch };
