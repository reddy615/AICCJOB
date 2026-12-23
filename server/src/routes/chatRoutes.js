const express = require('express');
const authenticateUser = require('../middleware/authenticateUser');
const validateMatchId = require('../middleware/validateMatchId');
const chatRateLimiter = require('../middleware/chatRateLimit');
const chatController = require('../controllers/chatController');
const {
  validateChatHistoryQuery,
  validateChatSubmission
} = require('../validators/chatValidators');

const router = express.Router({ mergeParams: true });

router.get(
  '/',
  authenticateUser,
  validateMatchId,
  validateChatHistoryQuery,
  chatController.getHistory
);
router.post(
  '/',
  authenticateUser,
  validateMatchId,
  validateChatSubmission,
  chatController.ensureMatchExists,
  chatRateLimiter,
  chatController.submit
);

module.exports = router;
