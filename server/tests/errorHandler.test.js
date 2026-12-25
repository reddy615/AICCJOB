const errorHandler = require('../src/middleware/errorHandler');

describe('HTTP error logging', () => {
  test('logs only sanitized diagnostics for unexpected errors', () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    const error = Object.assign(new Error(
      'mongodb://user:password@host/db failed; authorization: Bearer eyJabc.def.ghi'
    ), {
      name: 'MongoServerError',
      code: 'ECONNRESET',
      requestHeaders: { authorization: 'Bearer secret' },
      apiKey: 'AIzaSensitiveKey'
    });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn()
    };
    const request = {
      id: 'request-123',
      method: 'POST',
      originalUrl: '/api/matches/demo/ask?private=value'
    };

    try {
      errorHandler(error, request, response, () => {});

      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith({
        error: { message: 'Internal server error' }
      });
      const logged = errorLog.mock.calls[0][0];
      expect(logged).toContain('request-123');
      expect(logged).toContain('/api/matches/demo/ask');
      expect(logged).not.toContain('password');
      expect(logged).not.toContain('secret');
      expect(logged).not.toContain('AIzaSensitiveKey');
      expect(logged).not.toContain('Bearer');
      expect(logged).not.toContain('requestHeaders');
      expect(logged).not.toContain('apiKey');
    } finally {
      errorLog.mockRestore();
    }
  });
});
