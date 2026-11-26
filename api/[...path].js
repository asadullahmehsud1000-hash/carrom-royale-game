const app = require('../src/app');
const { connectDatabase } = require('../src/config/database');

module.exports = async function handler(req, res) {
  // CORS preflight must work even if MongoDB is temporarily unavailable.
  if (req.method === 'OPTIONS') return app(req, res);

  try {
    await connectDatabase();
  } catch (error) {
    console.error('MongoDB connection failed:', {
      name: error.name,
      message: error.message,
      code: error.code
    });
    return res.status(503).json({ error: 'Database unavailable' });
  }

  return app(req, res);
};
