// Runs database/seeds/*.sql (departments + verified aliases). Idempotent.
const { pool } = require('../config/db');
const { seed } = require('./migrate');

seed()
  .then(() => pool.end())
  .catch((err) => {
    console.error('seed failed:', err.message);
    process.exit(1);
  });
