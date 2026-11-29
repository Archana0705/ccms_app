const alerts = require('../services/hearingAlertService');
const { oneOf, pagination, positiveInt, text } = require('../utils/validate');

// GET /api/alerts/hearings?priority=&department_id=&as_of=YYYY-MM-DD&page=
async function hearings(req, res) {
  const q = req.query;
  res.json(await alerts.listAlerts(req.user, {
    ...pagination(q),
    priority: oneOf(q.priority, 'priority', alerts.PRIORITY_ORDER),
    department_id: positiveInt(q.department_id, 'department_id'),
    as_of: text(q.as_of, 'as_of', { max: 10 }),
  }));
}

module.exports = { hearings };
