// Vercel entry point. vercel.json rewrites every path to /api, so all requests land here
// with their original URL, and the Express app does its own routing.
// The database connection is opened lazily inside the app (see src/app.js).
module.exports = require('../src/app');
