const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { asyncHandler: h } = require('../middleware/errorHandler');
const ref = require('../controllers/referenceController');
const cases = require('../controllers/casesController');
const ing = require('../controllers/ingestionController');
const ai = require('../controllers/aiController');
const alerts = require('../controllers/alertsController');

const router = express.Router();

// Public
router.get('/health', h(ref.health));
router.post('/auth/login', h(ref.login));

// Everything below needs a token
router.use(requireAuth);
router.get('/auth/me', h(ref.me));
router.get('/departments', h(ref.departments));
router.get('/users', h(ref.users));

router.get('/cases', h(cases.list));
router.get('/cases/:id', h(cases.detail));
router.get('/cases/:id/history', h(cases.history));
router.patch('/cases/:id/route', h(cases.route)); // role checks inside the service
router.patch('/cases/:id/assign', h(cases.assign));
router.patch('/cases/:id/status', h(cases.status));
router.post('/cases/:id/opened', h(cases.opened)); // records a real "ASO opened the case" event

router.post('/ingestion/run', requireRole('CCMS_CELL'), h(ing.run));
router.get('/ingestion/history', requireRole('CCMS_CELL', 'DEPUTY_SECRETARY'), h(ing.history));
router.get('/ingestion/reconciliation', requireRole('CCMS_CELL', 'DEPUTY_SECRETARY'), h(ing.reconciliation));
router.post('/ingestion/reconciliation', requireRole('CCMS_CELL'), h(ing.reconcile));

router.get('/dashboard/summary', h(ing.summary));
router.get('/alerts/hearings', h(alerts.hearings)); // in-app hearing alerts, scoped by role

// AI routing (advisory suggestions from the Python service)
router.get('/ai/health', h(ai.health));
router.post('/ai/predict', h(ai.predict));
router.get('/ai/evaluation', h(ai.evaluation));
router.get('/ai/predictions', h(ai.predictions));

// Case Assistant (RAG over the case's history; access checked per case)
router.get('/assistant/health', h(ai.assistantHealth));
router.post('/assistant/ask', h(ai.ask));

module.exports = router;
