const http = require('node:http');
const { Server } = require('socket.io');
const app = require('./app');
const env = require('./config/env');
const { isOriginAllowed } = require('./config/origins');
const { connectDatabase } = require('./config/database');
const { setupSockets } = require('./sockets');

async function start() {
  await connectDatabase();
  const httpServer = http.createServer(app);
  // Same origin rules as the REST API (CLIENT_ORIGIN, and "null" only when ALLOW_NULL_ORIGIN=true).
  // The socket login token travels in the connection payload, not in cookies, so credentials are not needed.
  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
      methods: ['GET', 'POST']
    }
  });

  if (env.REDIS_URL) {
    const { createClient } = require('redis');
    const { createAdapter } = require('@socket.io/redis-adapter');
    const pubClient = createClient({ url: env.REDIS_URL });
    const subClient = pubClient.duplicate();
    pubClient.on('error', error => console.error('Redis publisher error:', error));
    subClient.on('error', error => console.error('Redis subscriber error:', error));
    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
  }

  setupSockets(io);
  httpServer.listen(env.PORT, () => console.log(`Carrom Royale backend listening on port ${env.PORT}`));
  const shutdown = () => httpServer.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch(error => {
  console.error('Backend startup failed:', error);
  process.exit(1);
});
