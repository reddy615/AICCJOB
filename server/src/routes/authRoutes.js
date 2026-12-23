const express = require('express');
const authController = require('../controllers/authController');
const authenticateUser = require('../middleware/authenticateUser');
const { requireObjectBody, validateSignup, validateLogin } = require('../validators/authValidators');

const router = express.Router();

router.post('/signup', requireObjectBody, validateSignup, authController.signup);
router.post('/login', requireObjectBody, validateLogin, authController.login);
router.get('/me', authenticateUser, authController.me);

module.exports = router;
