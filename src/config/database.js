const mongoose = require('mongoose');
const env = require('./env');

let connectionPromise;

async function connectDatabase() {
  if (mongoose.connection.readyState === 1) return mongoose.connection;

  if (!connectionPromise) {
    connectionPromise = mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000
    }).then(connection => {
      console.log('MongoDB connected');
      return connection;
    }).catch(error => {
      connectionPromise = undefined;
      throw error;
    });
  }

  return connectionPromise;
}

module.exports = { connectDatabase };
