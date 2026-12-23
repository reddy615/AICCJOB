const express = require('express');
const authenticateUser = require('../middleware/authenticateUser');
const authorizeRoles = require('../middleware/authorizeRoles');
const validateMatchId = require('../middleware/validateMatchId');
const predictionController = require('../controllers/predictionController');
const leaderboardController = require('../controllers/leaderboardController');
const {
  validatePaginationQuery,
  validatePredictionSubmission
} = require('../validators/predictionValidators');

const router = express.Router({ mergeParams: true });
router.use(validateMatchId);
router.get('/leaderboard', authenticateUser, validatePaginationQuery, leaderboardController.getMatchLeaderboard);
router.get('/predictions/me', authenticateUser, validatePaginationQuery, predictionController.getMine);
router.post(
  '/predictions',
  authenticateUser,
  authorizeRoles('fan'),
  validatePredictionSubmission,
  predictionController.submit
);

module.exports = router;
