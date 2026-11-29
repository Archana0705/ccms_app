const ingestion = require('../services/ingestionService');
const dashboard = require('../services/dashboardService');
const { pagination } = require('../utils/validate');
const { AppError } = require('../utils/errors');

// POST /api/ingestion/run  -> one incremental run now (same code path as the 2-hourly job)
async function run(req, res) {
  const result = await ingestion.runIngestion({ trigger: 'MANUAL' });
  const code = result.status === 'SUCCESS' ? 200 : result.status === 'SKIPPED' ? 409 : 502;
  res.status(code).json(result);
}

async function history(req, res) {
  const { page, page_size } = pagination(req.query);
  res.json(await ingestion.ingestionHistory({ limit: page_size, offset: (page - 1) * page_size }));
}

// GET /api/ingestion/reconciliation -> read-only comparison HC vs CCMS
async function reconciliation(req, res) {
  try {
    res.json(await ingestion.reconciliationReport());
  } catch (err) {
    throw new AppError(502, `Could not read the High Court middleware: ${err.message}`);
  }
}

// POST /api/ingestion/reconciliation -> recover everything missing (full-window run)
async function reconcile(req, res) {
  const result = await ingestion.runReconciliation({ trigger: 'RECONCILIATION' });
  const code = result.status === 'SUCCESS' ? 200 : result.status === 'SKIPPED' ? 409 : 502;
  res.status(code).json(result);
}

async function summary(req, res) {
  res.json(await dashboard.summary());
}

module.exports = { run, history, reconciliation, reconcile, summary };
