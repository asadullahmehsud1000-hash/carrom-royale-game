const http = require('node:http');
const { Server } = require('socket.io');
const app = require('./app');
const env = require('./config/env');
const { connectDatabase } = require('./config/database');
const { setupSockets } = require('./sockets');

async function start() {
  await connectDatabase();
  const httpServer = http.createServer(app);
  const origins = env.CLIENT_ORIGIN.split(',').map(origin => origin.trim());
  const io = new Server(httpServer, { cors: { origin: origins, credentials: true } });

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
