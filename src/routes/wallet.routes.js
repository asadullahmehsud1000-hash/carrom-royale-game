const router = require('express').Router();
const { authenticate } = require('../middleware/authenticate');
const WalletTransaction = require('../models/WalletTransaction');

router.get('/', authenticate, async (req, res, next) => {
  try {
    const transactions = await WalletTransaction.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(30).lean();
    res.json({ coins: req.user.coins, transactions });
  } catch (error) { next(error); }
});

module.exports = router;
