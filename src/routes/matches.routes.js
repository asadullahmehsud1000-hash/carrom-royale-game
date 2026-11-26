const router = require('express').Router();
const { authenticate } = require('../middleware/authenticate');
const MatchRecord = require('../models/MatchRecord');

router.get('/', authenticate, async (req, res, next) => {
  try {
    const playerFilter = { 'players.userId': req.user.id };
    const [matches, totalPlayed, totalWins] = await Promise.all([
      MatchRecord.find(playerFilter).sort({ finishedAt: -1 }).limit(30).lean(),
      MatchRecord.countDocuments(playerFilter),
      MatchRecord.countDocuments({ winnerIds: req.user.id })
    ]);
    res.json({ matches, totalPlayed, totalWins });
  } catch (error) { next(error); }
});

module.exports = router;
