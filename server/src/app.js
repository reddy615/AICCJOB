const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const healthRoutes = require('./routes/healthRoutes');
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const matchRoutes = require('./routes/matchRoutes');
const predictionRoutes = require('./routes/predictionRoutes');
const chatRoutes = require('./routes/chatRoutes');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');
const requestContext = require('./middleware/requestContext');
const getAllowedOrigins = require('./config/allowedOrigins');
const AppError = require('./utils/AppError');

const defaultFrontendBuildPath = path.resolve(__dirname, '../../client/dist');

function createApp({ frontendBuildPath = defaultFrontendBuildPath } = {}) {
  const app = express();
  const allowedOrigins = getAllowedOrigins();
  const resolvedFrontendBuildPath = path.resolve(frontendBuildPath);
  const frontendIndexPath = path.join(resolvedFrontendBuildPath, 'index.html');

  app.disable('x-powered-by');
  app.use(requestContext);
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new AppError('Origin is not allowed by CORS', 403));
    }
  }));
  app.use(express.json({ limit: '10kb' }));
  app.use('/api', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/matches/:id/chat', chatRoutes);
  app.use('/api/matches/:id', predictionRoutes);
  app.use('/api/matches', matchRoutes);

  app.use('/api', notFound);
  app.use('/ws', notFound);
  app.use(express.static(resolvedFrontendBuildPath, { index: false }));
  app.get('*', (req, res, next) => {
    if (!req.accepts('html') || path.extname(req.path)) return next();
    if (!fs.existsSync(frontendIndexPath)) {
      return res.status(503).json({
        error: { message: 'Frontend build is unavailable' }
      });
    }
    return res.sendFile(frontendIndexPath, (error) => {
      if (error) next(error);
    });
  });
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

const app = createApp();
app.createApp = createApp;

module.exports = app;
