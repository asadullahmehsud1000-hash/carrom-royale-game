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

  const matchmaking = setupSockets(io);
  app.locals.presence = matchmaking.presence; // read by GET /api/presence
  httpServer.listen(env.PORT, () => console.log(`Carrom Royale backend listening on port ${env.PORT}`));
  // Redeploy / restart: end running matches and refund their players first (up to 8 s), then stop. A hard crash is handled by the sweeper.
  const shutdown = async () => {
    await Promise.race([matchmaking.manager.abortAll('The server is restarting. Your entry fee was refunded.'), new Promise(resolve => setTimeout(resolve, 8000))]);
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch(error => {
  console.error('Backend startup failed:', error);
  process.exit(1);
});
