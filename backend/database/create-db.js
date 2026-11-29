// Creates the ccms_db database if it does not exist. Never drops or alters an existing database.
const { Client } = require('pg');
const config = require('../config');

async function main() {
  if (config.db.url) {
    console.log('DATABASE_URL is set - the hosted database already exists, nothing to create.');
    return;
  }
  const name = config.db.database;
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('PGDATABASE must be a simple lower-case identifier');

  // Connect to the default maintenance database to issue CREATE DATABASE.
  const client = new Client({ ...config.db, database: process.env.PGMAINTENANCE_DB || 'postgres' });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount) {
      console.log(`Database "${name}" already exists - leaving it unchanged.`);
    } else {
      await client.query(`CREATE DATABASE ${name} ENCODING 'UTF8'`);
      console.log(`Database "${name}" created.`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('create-db failed:', err.message);
  process.exit(1);
});
