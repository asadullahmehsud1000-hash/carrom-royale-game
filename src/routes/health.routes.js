const router = require('express').Router();

router.get('/', (_req, res) => res.json({ ok: true, service: 'carrom-royale-backend' }));

module.exports = router;
