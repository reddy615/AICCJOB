const mockConnectDatabase = jest.fn();
const mockDisconnectDatabase = jest.fn();
const mockConnectRedis = jest.fn();
const mockCloseRedis = jest.fn();
const mockInitializeDemoMatch = jest.fn();
const mockUserInit = jest.fn();
const mockChatInit = jest.fn();
const mockCommentaryInit = jest.fn();
const mockSimulatorFenceInit = jest.fn();
const mockInitializeSocketServer = jest.fn();
const mockCloseSocketServer = jest.fn();
const mockStartSimulation = jest.fn();
const mockStopSimulation = jest.fn();
const mockDrainCommentaryQueue = jest.fn();
const mockListen = jest.fn();
const mockCreateServer = jest.fn();

jest.mock('../src/config/database', () => ({
  connectDatabase: (...args) => mockConnectDatabase(...args),
  disconnectDatabase: (...args) => mockDisconnectDatabase(...args)
}));

jest.mock('../src/app', () => ({}));

jest.mock('../src/config/redis', () => ({
  connectRedis: (...args) => mockConnectRedis(...args),
  closeRedis: (...args) => mockCloseRedis(...args)
}));

jest.mock('../src/services/matchService', () => ({
  initializeDemoMatch: (...args) => mockInitializeDemoMatch(...args)
}));

jest.mock('../src/services/commentaryService', () => ({
  drainCommentaryQueue: (...args) => mockDrainCommentaryQueue(...args)
}));

jest.mock('../src/models/ChatMessage', () => ({
  init: (...args) => mockChatInit(...args)
}));

jest.mock('../src/models/Commentary', () => ({
  init: (...args) => mockCommentaryInit(...args)
}));

jest.mock('../src/models/User', () => ({
  init: (...args) => mockUserInit(...args)
}));

jest.mock('../src/models/SimulatorFence', () => ({
  init: (...args) => mockSimulatorFenceInit(...args)
}));

jest.mock('../src/services/socketService', () => ({
  initializeSocketServer: (...args) => mockInitializeSocketServer(...args),
  closeSocketServer: (...args) => mockCloseSocketServer(...args)
}));

jest.mock('../src/services/ballSimulatorService', () => ({
  startSimulation: (...args) => mockStartSimulation(...args),
  stopSimulation: (...args) => mockStopSimulation(...args)
}));

jest.mock('http', () => ({
  createServer: (...args) => mockCreateServer(...args)
}));

const { startServer } = require('../server');

describe('application startup initialization', () => {
  let mockServer;
  let processOnSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = 'startup-test-secret-with-at-least-32-chars';
    process.env.MONGO_URI = 'mongodb://localhost/krikbuzz-startup-test';
    process.env.SIMULATION_ENABLED = 'false';
    process.env.REDIS_REQUIRED = 'false';
    process.env.REDIS_FALLBACK_POLICY = 'local';
    mockConnectDatabase.mockResolvedValue();
    mockDisconnectDatabase.mockResolvedValue();
    mockConnectRedis.mockResolvedValue(null);
    mockCloseRedis.mockResolvedValue();
    mockInitializeDemoMatch.mockResolvedValue({ matchId: 'demo' });
    mockUserInit.mockResolvedValue();
    mockChatInit.mockResolvedValue();
    mockCommentaryInit.mockResolvedValue();
    mockSimulatorFenceInit.mockResolvedValue();
    mockInitializeSocketServer.mockReturnValue();
    mockCloseSocketServer.mockResolvedValue();
    mockStartSimulation.mockReturnValue();
    mockStopSimulation.mockResolvedValue();
    mockDrainCommentaryQueue.mockResolvedValue();

    mockServer = {
      once: jest.fn().mockReturnThis(),
      removeListener: jest.fn().mockReturnThis(),
      listen: (...args) => mockListen(...args),
      close: jest.fn(),
      listening: true
    };
    mockListen.mockImplementation((_port, callback) => callback());
    mockCreateServer.mockReturnValue(mockServer);
    processOnSpy = jest.spyOn(process, 'on').mockImplementation(() => process);
  });

  afterEach(() => {
    processOnSpy.mockRestore();
  });

  test('awaits User index initialization before HTTP startup accepts requests', async () => {
    await startServer();

    expect(mockUserInit).toHaveBeenCalledTimes(1);
    expect(mockUserInit.mock.invocationCallOrder[0])
      .toBeLessThan(mockListen.mock.invocationCallOrder[0]);
    expect(mockInitializeSocketServer).toHaveBeenCalledTimes(1);
    expect(mockInitializeSocketServer.mock.invocationCallOrder[0])
      .toBeLessThan(mockListen.mock.invocationCallOrder[0]);
  });

  test('User initialization failure prevents HTTP startup and closes dependencies', async () => {
    mockUserInit.mockRejectedValueOnce(new Error('user index initialization failed'));

    await expect(startServer()).rejects.toThrow('user index initialization failed');

    expect(mockListen).not.toHaveBeenCalled();
    expect(mockInitializeSocketServer).not.toHaveBeenCalled();
    expect(mockCloseRedis).toHaveBeenCalledTimes(1);
    expect(mockDisconnectDatabase).toHaveBeenCalledTimes(1);
    expect(mockStartSimulation).not.toHaveBeenCalled();
  });
});
