const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const { validateEnvironment } = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/database');
const User = require('../models/User');
const { safeErrorDiagnostics } = require('../utils/safeErrorDiagnostics');

async function bootstrapAdmin() {
  validateEnvironment();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('ADMIN_EMAIL must be a valid email address');
  }
  if (!password || password.length < 12 || password.length > 72) {
    throw new Error('ADMIN_PASSWORD must be between 12 and 72 characters');
  }

  await connectDatabase();
  try {
    const existing = await User.findOne({ email });
    if (existing) throw new Error('An account already exists for ADMIN_EMAIL; bootstrap did not change it');
    await User.create({ name: 'Krikbuzz Administrator', email, password, role: 'admin' });
    console.log('Admin account created successfully');
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module) {
  bootstrapAdmin().catch((error) => {
    console.error(JSON.stringify(safeErrorDiagnostics(error, {
      event: 'admin_bootstrap_failed'
    })));
    process.exitCode = 1;
  });
}

module.exports = bootstrapAdmin;
