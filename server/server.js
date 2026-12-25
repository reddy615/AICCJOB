const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const http = require('http');
const app = require('./src/app');
const { validateEnvironment } = require('./src/config/env');
const { connectDatabase, disconnectDatabase } = require('./src/config/database');
const { initializeDemoMatch } = require('./src/services/matchService');
const { drainCommentaryQueue } = require('./src/services/commentaryService');
const ChatMessage = require('./src/models/ChatMessage');
const Commentary = require('./src/models/Commentary');
const User = require('./src/models/User');
const SimulatorFence = require('./src/models/SimulatorFence');
const { startSimulation, stopSimulation } = require('./src/services/ballSimulatorService');
const { initializeSocketServer, closeSocketServer } = require('./src/services/socketService');
const { connectRedis, closeRedis } = require('./src/config/redis');
const { safeErrorDiagnostics } = require('./src/utils/safeErrorDiagnostics');

async function startServer() {
  validateEnvironment();
  await connectDatabase();
  let redisAdapter;
  try {
    redisAdapter = await connectRedis();
  } catch (error) {
    await disconnectDatabase();
    throw error;
  }
  let demoMatch;
  try {
    demoMatch = await initializeDemoMatch();
    await Promise.all([
      ChatMessage.init(),
      Commentary.init(),
      SimulatorFence.init(),
      User.init()
    ]);
  } catch (error) {
    await closeRedis();
    await disconnectDatabase();
    throw error;
  }

  const port = Number(process.env.PORT) || 5000;
  const server = http.createServer(app);
  try {
    initializeSocketServer(server, demoMatch, redisAdapter);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await closeSocketServer();
    await disconnectDatabase();
    throw error;
  }
  console.log(`Krikbuzz Live API listening on port ${port}`);
  if ((process.env.SIMULATION_ENABLED || 'true').toLowerCase() === 'true') {
    startSimulation('demo');
  }

  let isShuttingDown = false;
  const shutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`${signal} received; shutting down gracefully`);
    try {
      await stopSimulation('demo');
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'shutdown_stop_simulation_failed'
      })));
      process.exitCode = 1;
    }
    try {
      await drainCommentaryQueue();
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'shutdown_drain_commentary_failed'
      })));
      process.exitCode = 1;
    }
    try {
      await closeSocketServer();
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'shutdown_close_socket_failed'
      })));
      process.exitCode = 1;
      server.close();
    }
    try {
      await new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(resolve);
      });
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'shutdown_close_http_failed'
      })));
      process.exitCode = 1;
    }
    try {
      await closeRedis();
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'shutdown_close_redis_failed'
      })));
      process.exitCode = 1;
    }
    try {
      await disconnectDatabase();
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'shutdown_disconnect_mongo_failed'
      })));
      process.exitCode = 1;
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(JSON.stringify(safeErrorDiagnostics(error, {
      event: 'server_start_failed'
    })));
    process.exitCode = 1;
  });
}

module.exports = { startServer };
