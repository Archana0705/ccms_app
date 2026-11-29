const caseService = require('../services/caseService');
const { positiveInt, oneOf, text, pagination } = require('../utils/validate');
const { AppError } = require('../utils/errors');

function caseId(req) {
  const id = positiveInt(req.params.id, 'id', { required: true });
  if (!id) throw new AppError(422, 'id must be a positive number');
  return id;
}

async function list(req, res) {
  const q = req.query;
  const filters = {
    ...pagination(q),
    search: text(q.search, 'search', { max: 100 }),
    status: oneOf(q.status, 'status', caseService.STATUSES),
    department_id: positiveInt(q.department_id, 'department_id'),
    queue: oneOf(q.queue, 'queue', ['manual_review', 'rejected', 'unassigned', 'conflicts', 'low_confidence']),
    hearing_within_days: positiveInt(q.hearing_within_days, 'hearing_within_days', { max: 365 }),
    sort: oneOf(q.sort, 'sort', ['received', 'hearing']),
  };
  res.json(await caseService.listCases(req.user, filters));
}

async function detail(req, res) {
  res.json(await caseService.getCase(req.user, caseId(req)));
}

async function history(req, res) {
  res.json(await caseService.getHistory(req.user, caseId(req)));
}

async function route(req, res) {
  const body = req.body || {};
  res.json(await caseService.routeCase(req.user, caseId(req), {
    department_id: positiveInt(body.department_id, 'department_id', { required: true }),
    note: text(body.note, 'note'),
  }));
}

async function assign(req, res) {
  const body = req.body || {};
  res.json(await caseService.assignCase(req.user, caseId(req), {
    aso_user_id: text(body.aso_user_id, 'aso_user_id', { required: true, max: 20 }),
    note: text(body.note, 'note'),
  }));
}

async function status(req, res) {
  const body = req.body || {};
  res.json(await caseService.updateStatus(req.user, caseId(req), {
    status: oneOf(body.status, 'status', caseService.STATUSES, { required: true }),
    note: text(body.note, 'note'),
  }));
}

async function opened(req, res) {
  res.json(await caseService.markOpened(req.user, caseId(req)));
}

module.exports = { list, detail, history, route, assign, status, opened };
