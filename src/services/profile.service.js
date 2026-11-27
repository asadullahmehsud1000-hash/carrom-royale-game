const User = require('../models/User');
const MatchRecord = require('../models/MatchRecord');

/*
 * What an opponent can see about a player: it is only what proves the account is a real, established one.
 * No email, no coins, no internal ids beyond the match.
 */
async function playerProfile(userId) {
  try {
    const [user, played, wins] = await Promise.all([
      User.findById(userId).select('createdAt emailVerified'),
      MatchRecord.countDocuments({ 'players.userId': userId }),
      MatchRecord.countDocuments({ winnerIds: userId })
    ]);
    return { verified: Boolean(user && user.emailVerified), since: user ? user.createdAt : null, played, wins };
  } catch (error) {
    console.error('Could not load player profile:', error.message);
    return { verified: false, since: null, played: 0, wins: 0 };
  }
}

module.exports = { playerProfile };
