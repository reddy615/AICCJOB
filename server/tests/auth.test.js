const bcrypt = require('bcrypt');
const request = require('supertest');

jest.setTimeout(30000);

const mockUsers = new Map();
let mockNextId = 0;

jest.mock('../src/models/User', () => {
  const bcryptModule = require('bcrypt');
  const toDocument = (record) => ({
    ...record,
    comparePassword: (candidate) => bcryptModule.compare(candidate, record.password)
  });

  return {
    create: jest.fn(async ({ name, email, password, role = 'fan' }) => {
      if (mockUsers.has(email)) {
        const duplicateError = new Error('Duplicate email');
        duplicateError.code = 11000;
        throw duplicateError;
      }
      const record = {
        _id: String(++mockNextId),
        name,
        email,
        password: await bcryptModule.hash(password, 12),
        role
      };
      mockUsers.set(email, record);
      return toDocument(record);
    }),
    findOne: jest.fn(({ email }) => ({
      select: async () => {
        const record = mockUsers.get(email);
        return record ? toDocument(record) : null;
      }
    })),
    findById: jest.fn(async (id) => {
      const record = [...mockUsers.values()].find((user) => user._id === id);
      return record ? toDocument(record) : null;
    })
  };
});

let app;

beforeAll(() => {
  process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  process.env.JWT_EXPIRES_IN = '1h';
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  app = require('../src/app');
});

beforeEach(() => {
  mockUsers.clear();
  mockNextId = 0;
});

describe('health endpoint', () => {
  test('returns the exact public health response', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});

describe('signup and login', () => {
  const account = { name: 'Test User', email: 'test@example.com', password: 'Password123' };

  test('creates an account, returns a token, and stores a bcrypt hash', async () => {
    const response = await request(app).post('/api/auth/signup').send(account);
    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({ name: 'Test User', email: account.email, role: 'fan' });
    expect(response.body.user.password).toBeUndefined();
    expect(response.body.token).toEqual(expect.any(String));

    const stored = mockUsers.get(account.email);
    expect(stored.password).not.toBe(account.password);
    expect(stored.password).toMatch(/^\$2[aby]\$/);
    await expect(bcrypt.compare(account.password, stored.password)).resolves.toBe(true);

    const ActualUser = jest.requireActual('../src/models/User');
    const modelDocument = new ActualUser({ ...account });
    await ActualUser.schema.s.hooks.execPre('save', modelDocument);
    expect(modelDocument.password).not.toBe(account.password);
    await expect(bcrypt.compare(account.password, modelDocument.password)).resolves.toBe(true);
  });

  test('normalizes email and never accepts a client-supplied admin role', async () => {
    const response = await request(app).post('/api/auth/signup').send({
      ...account, email: '  TEST@example.com ', role: 'admin'
    });
    expect(response.status).toBe(201);
    expect(response.body.user.email).toBe(account.email);
    expect(response.body.user.role).toBe('fan');
  });

  test('returns conflict for duplicate email', async () => {
    await request(app).post('/api/auth/signup').send(account).expect(201);
    const duplicate = await request(app).post('/api/auth/signup').send(account);
    expect(duplicate.status).toBe(409);
  });

  test('rejects missing required fields', async () => {
    const response = await request(app).post('/api/auth/signup').send({ email: account.email });
    expect(response.status).toBe(400);
  });

  test('rejects passwords that exceed bcrypt UTF-8 byte limit', async () => {
    const response = await request(app).post('/api/auth/signup').send({
      ...account, password: 'é'.repeat(37)
    });
    expect(response.status).toBe(400);
  });

  test('logs in with valid credentials and rejects an incorrect password', async () => {
    await request(app).post('/api/auth/signup').send(account).expect(201);
    const valid = await request(app).post('/api/auth/login').send({
      email: account.email.toUpperCase(), password: account.password
    });
    expect(valid.status).toBe(200);
    expect(valid.body.user.password).toBeUndefined();
    await request(app).post('/api/auth/login').send({
      email: account.email, password: 'incorrect-password'
    }).expect(401);
  });
});

describe('authentication and authorization', () => {
  test('rejects a missing or invalid token and returns the current fan', async () => {
    await request(app).get('/api/auth/me').expect(401);
    await request(app).get('/api/auth/me')
      .set('Authorization', 'Bearer invalid-token').expect(401);
    const signup = await request(app).post('/api/auth/signup').send({
      name: 'Fan User', email: 'fan@example.com', password: 'Password123'
    });
    const me = await request(app).get('/api/auth/me')
      .set('Authorization', `Bearer ${signup.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: 'fan@example.com', role: 'fan' });
  });

  test('forbids fans and permits admins at the protected admin endpoint', async () => {
    const fan = await request(app).post('/api/auth/signup').send({
      name: 'Fan User', email: 'fan@example.com', password: 'Password123'
    });
    await request(app).get('/api/admin/test')
      .set('Authorization', `Bearer ${fan.body.token}`).expect(403);

    const admin = await require('../src/models/User').create({
      name: 'Admin User', email: 'admin@example.com',
      password: 'AdminPassword123', role: 'admin'
    });
    const { createToken } = require('../src/services/authService');
    const response = await request(app).get('/api/admin/test')
      .set('Authorization', `Bearer ${createToken(admin._id)}`);
    expect(response.status).toBe(200);
    expect(response.body.message).toBe('Admin access granted');
  });
});
