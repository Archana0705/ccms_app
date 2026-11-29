// Entry point: starts the REST API and the 2-hourly ingestion scheduler.
const config = require('./config');
const { pool } = require('./config/db');
const { createApp } = require('./app');
const { startScheduler } = require('./jobs/scheduler');

const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`CCMS API listening on http://localhost:${config.port}/api`);
});

const stopScheduler = config.ingestion.cronEnabled ? startScheduler() : () => {};

function shutdown() {
  stopScheduler();
  server.close(() => pool.end().then(() => process.exit(0)));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
