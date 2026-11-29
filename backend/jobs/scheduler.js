// node-cron schedules (Asia/Kolkata):
//   every 2 hours   -> incremental ingestion (retries inside; failure leaves checkpoint untouched)
//   nightly 02:30   -> full reconciliation run (recovers anything still missing)
// Overlaps are prevented by the advisory lock in ingestionService (an overlapping run is SKIPPED).
const cron = require('node-cron');
const config = require('../config');
const { runIngestion, runReconciliation } = require('../services/ingestionService');

function log(prefix, result) {
  const { status, runId, inserted, updated, error, window } = result;
  console.log(`[${prefix}] run ${runId} ${status}${window ? ` window=(${window.since}, ${window.until}]` : ''}` +
    (status === 'SUCCESS' ? ` inserted=${inserted} updated=${updated}` : '') + (error ? ` error=${error}` : ''));
}

function startScheduler() {
  const tz = { timezone: 'Asia/Kolkata' };
  const jobs = [
    cron.schedule(config.ingestion.fetchCron, () => {
      runIngestion({ trigger: 'CRON' }).then((r) => log('cron fetch', r)).catch((e) => console.error('[cron fetch] crashed:', e.message));
    }, tz),
    cron.schedule(config.ingestion.reconcileCron, () => {
      runReconciliation({ trigger: 'RECONCILIATION' }).then((r) => log('cron reconcile', r)).catch((e) => console.error('[cron reconcile] crashed:', e.message));
    }, tz),
  ];
  console.log(`[scheduler] fetch "${config.ingestion.fetchCron}", reconcile "${config.ingestion.reconcileCron}" (Asia/Kolkata), source=${config.ingestion.source}`);
  return () => jobs.forEach((j) => j.stop());
}

module.exports = { startScheduler };
