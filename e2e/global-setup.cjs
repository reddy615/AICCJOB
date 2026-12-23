const { MongoMemoryReplSet } = require('mongodb-memory-server');

module.exports = async function globalSetup() {
  const replicaSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' }
  });

  process.env.MONGO_URI = replicaSet.getUri();
  process.env.JWT_SECRET = 'playwright-ephemeral-secret-not-for-production';
  process.env.JWT_EXPIRES_IN = '1h';
  process.env.PORT = '5125';
  process.env.CLIENT_ORIGIN = 'http://127.0.0.1:5175';
  process.env.SIMULATION_ENABLED = 'false';
  process.env.GEMINI_API_KEY = '';
  process.env.ADMIN_EMAIL = 'pw-admin@example.test';
  process.env.ADMIN_PASSWORD = 'BrowserAdmin123!';

  const { connectDatabase, disconnectDatabase } = require('../server/src/config/database');
  const Match = require('../server/src/models/Match');
  const { initializeDemoMatch } = require('../server/src/services/matchService');
  const { ensureActiveInnings } = require('../server/src/services/inningsService');
  const bootstrapAdmin = require('../server/src/scripts/bootstrapAdmin');

  await connectDatabase();
  try {
    await initializeDemoMatch();
    const secondMatch = await Match.create({
      matchId: 'pw-fixture',
      title: 'Playwright Fixture Match',
      format: 'T20',
      status: 'scheduled',
      currentInnings: 1,
      cycleNumber: 1,
      teamA: { name: 'Harbor Hawks', shortName: 'HAW' },
      teamB: { name: 'Summit Strikers', shortName: 'STR' },
      battingTeam: 'HAW',
      bowlingTeam: 'STR',
      totalOvers: 20,
      lastSeq: 0
    });
    await ensureActiveInnings(secondMatch);
  } finally {
    await disconnectDatabase();
  }

  await bootstrapAdmin();
  const { startServer } = require('../server/server');
  const server = await startServer();
  const { stopSimulation } = require('../server/src/services/ballSimulatorService');
  const { drainCommentaryQueue } = require('../server/src/services/commentaryService');
  const { closeSocketServer } = require('../server/src/services/socketService');

  return async () => {
    await stopSimulation('demo');
    await drainCommentaryQueue();
    await closeSocketServer();
    await disconnectDatabase();
    await replicaSet.stop();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  };
};
