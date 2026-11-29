// PostgreSQL connection pool (pg package) and small helpers.
const { Pool, types } = require('pg');
const config = require('./index');

// Return dates/timestamps as strings so JavaScript never shifts them by time zone.
// The session time zone is Asia/Kolkata, so timestamptz values come back as "2026-11-12 16:07:11+05:30".
types.setTypeParser(1082, (v) => v); // date
types.setTypeParser(1114, (v) => v); // timestamp
types.setTypeParser(1184, (v) => v); // timestamptz
types.setTypeParser(20, (v) => parseInt(v, 10)); // bigint (ids, counts) -> number

if (!/^[a-z_][a-z0-9_]*$/.test(config.db.schema)) {
  throw new Error('PGSCHEMA must be a simple lower-case identifier');
}

const connection = config.db.url
  ? { connectionString: config.db.url }
  : { host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, database: config.db.database };

const pool = new Pool({
  ...connection,
  ssl: config.db.ssl ? { rejectUnauthorized: false } : undefined,
  max: 10,
  options: `-c search_path=${config.db.schema},public -c TimeZone=Asia/Kolkata`,
});

pool.on('error', (err) => console.error('[db] idle client error:', err.message));

function query(text, params) {
  return pool.query(text, params);
}

// Run fn(client) inside BEGIN/COMMIT; roll back on any error.
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Insert many rows in chunks: bulkInsert(client, 'table', ['a','b'], [[1,2],[3,4]], 'ON CONFLICT DO NOTHING')
async function bulkInsert(client, table, columns, rows, suffix = '') {
  if (!rows.length) return 0;
  const perChunk = Math.floor(60000 / columns.length);
  let inserted = 0;
  for (let i = 0; i < rows.length; i += perChunk) {
    const chunk = rows.slice(i, i + perChunk);
    const params = [];
    const values = chunk.map((row) => {
      const ph = row.map((v) => {
        params.push(v);
        return '$' + params.length;
      });
      return '(' + ph.join(',') + ')';
    });
    const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES ${values.join(',')} ${suffix}`;
    const res = await client.query(sql, params);
    inserted += res.rowCount;
  }
  return inserted;
}

module.exports = { pool, query, withTransaction, bulkInsert };
