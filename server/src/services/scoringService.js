const { applyDeliveryToInnings } = require('../utils/cricketScoring');

function scoreDelivery(innings, delivery, totalOvers) {
  return applyDeliveryToInnings(innings, delivery, totalOvers);
}

module.exports = { scoreDelivery };
