// Runs every database/migrations/*.sql file once, in name order, recording each in schema_migrations.
const fs = require('fs');
const path = require('path');
const { pool } = require('../config/db');
const config = require('../config');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

async function migrate({ quiet = false } = {}) {
  const client = await pool.connect();
  try {
    if (config.db.schema !== 'public') await client.query(`CREATE SCHEMA IF NOT EXISTS ${config.db.schema}`);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        if (!quiet) console.log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`${file}: ${err.message}`);
      }
    }
    if (!quiet) console.log(`migrations up to date (schema "${config.db.schema}")`);
  } finally {
    client.release();
  }
}

async function seed({ quiet = false } = {}) {
  const dir = path.join(__dirname, 'seeds');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const res = await pool.query(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!quiet) console.log(`seed ${file}: ${res.rowCount} new rows`);
  }
}

module.exports = { migrate, seed };

if (require.main === module) {
  migrate()
    .then(() => pool.end())
    .catch((err) => {
      console.error('migration failed:', err.message);
      process.exit(1);
    });
}
