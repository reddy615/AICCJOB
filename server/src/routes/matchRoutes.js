const express = require('express');
const matchController = require('../controllers/matchController');
const ballController = require('../controllers/ballController');
const simulationController = require('../controllers/simulationController');
const aiMatchController = require('../controllers/aiMatchController');
const authenticateUser = require('../middleware/authenticateUser');
const authorizeRoles = require('../middleware/authorizeRoles');
const validateMatchId = require('../middleware/validateMatchId');
const askMatchRateLimit = require('../middleware/askMatchRateLimit');
const { validateBallHistoryQuery, rejectSimulationInput } = require('../validators/matchValidators');
const {
  validateAskQuestion,
  validateCommentaryHistoryQuery
} = require('../validators/askMatchValidators');

const router = express.Router();

router.get('/', matchController.listMatches);
router.post(
  '/:id/ask',
  authenticateUser,
  validateMatchId,
  validateAskQuestion,
  aiMatchController.ensureMatchExists,
  askMatchRateLimit,
  aiMatchController.ask
);
router.get(
  '/:id/commentary',
  authenticateUser,
  validateMatchId,
  validateCommentaryHistoryQuery,
  aiMatchController.getCommentary
);
router.get('/:id/balls', validateMatchId, validateBallHistoryQuery, ballController.getHistory);
router.post(
  '/:id/simulate',
  validateMatchId,
  authenticateUser,
  authorizeRoles('admin'),
  rejectSimulationInput,
  simulationController.simulate
);
router.get('/:id', validateMatchId, matchController.getMatch);

module.exports = router;
