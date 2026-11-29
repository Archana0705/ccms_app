// CLI: run one ingestion (or reconciliation) now.
//   npm run ingest                 -> incremental run
//   npm run ingest -- --reconcile  -> full reconciliation run (recovers missing cases)
//   npm run ingest -- --report     -> read-only reconciliation report
const { pool } = require('../config/db');
const { runIngestion, runReconciliation, reconciliationReport } = require('../services/ingestionService');

async function main() {
  const args = process.argv.slice(2);
  let result;
  if (args.includes('--report')) {
    result = await reconciliationReport();
    result = { ...result, missing_in_ccms: result.missing_in_ccms.slice(0, 25) };
  } else if (args.includes('--reconcile')) {
    result = await runReconciliation({ trigger: 'CLI' });
  } else {
    result = await runIngestion({ trigger: 'CLI' });
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'FAILED') process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
