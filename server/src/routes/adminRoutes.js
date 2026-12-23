const express = require('express');
const authenticateUser = require('../middleware/authenticateUser');
const authorizeRoles = require('../middleware/authorizeRoles');

const router = express.Router();

router.get('/test', authenticateUser, authorizeRoles('admin'), (_req, res) => {
  res.status(200).json({ status: 'ok', message: 'Admin access granted' });
});

module.exports = router;
