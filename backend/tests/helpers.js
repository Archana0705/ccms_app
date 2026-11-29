// Shared test helpers. Every DB test file sets PGSCHEMA=ccms_test BEFORE requiring anything,
// so tests run in their own schema inside ccms_db and never touch the real tables.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { pool } = require('../config/db');
const { migrate, seed } = require('../database/migrate');
const { readCsv } = require('../utils/csv');
const { buildRouter, normalizeName } = require('../services/routingService');

const TEST_SCHEMA = 'ccms_test';

async function resetSchema() {
  if (config.db.schema !== TEST_SCHEMA) throw new Error(`Refusing to reset schema "${config.db.schema}" - tests must use ${TEST_SCHEMA}`);
  await pool.query(`DROP SCHEMA IF EXISTS ${TEST_SCHEMA} CASCADE`);
  await migrate({ quiet: true });
  await seed({ quiet: true });
  require('../services/routingService').reloadRouter();
}

async function loadUsers() {
  const deps = new Map((await pool.query('SELECT id, name FROM departments')).rows.map((d) => [d.name, d.id]));
  for (const u of readCsv(path.join(config.paths.data, 'ccms_users.csv'))) {
    await pool.query(
      `INSERT INTO users (user_id, role, department_id, designation, mobile_whatsapp) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [u.user_id, u.role, u.department === '(all)' ? null : deps.get(u.department), u.designation, u.mobile_whatsapp],
    );
  }
}

// Router built straight from the files (no DB) - used by the pure routing tests.
function fileRouter() {
  const deps = readCsv(path.join(config.paths.data, 'ai', 'departments.csv')).map((d, i) => ({ id: i + 1, name: d.department }));
  const sql = fs.readFileSync(path.join(__dirname, '..', 'database', 'seeds', '002_department_aliases.sql'), 'utf8');
  const aliases = [...sql.matchAll(/\('([^']+)',\s*'([^']+)',\s*'([^']+)'\)/g)].map((m) => ({ alias: m[1], norm: m[2], department_name: m[3] }));
  return { router: buildRouter(deps, aliases), deps, aliases, normalizeName };
}

// An in-memory HC source. `records` use the CSV column names; same "as of until" rules as the mock.
function memorySource(records, { failTimes = 0, resend = false } = {}) {
  const { createCsvSource } = require('../services/hcSource');
  const inner = createCsvSource({ records });
  let failuresLeft = failTimes;
  let calls = 0;
  return {
    name: 'test',
    get calls() {
      return calls;
    },
    async fetchCases(w) {
      calls++;
      if (failuresLeft > 0) {
        failuresLeft--;
        throw new Error('HC middleware HTTP 503');
      }
      const out = await inner.fetchCases(w);
      return resend ? [...out, ...out] : out; // simulate the middleware sending records twice
    },
  };
}

function hcRecord(over = {}) {
  return {
    cnr: 'HCMA019999992026', sr_no: 'SR/90001/2026', case_no: 'WP/90001/2026', case_type: 'WP', court: 'Madras',
    petitioner_name: 'நா. ராஜேஸ்வரி', // 39 bytes in UTF-8: the old job cut this at 30 bytes
    respondents: 'R-1 The Secretary to Government, Public (Services.B) Dept., Secretariat, Chennai 600 009',
    efiled_at: '2026-11-03 16:12:00', registered_sr_at: '2026-11-04 11:05:27', cnr_issued_at: '2026-11-05 12:40:03',
    marked_government_case_at: '2026-11-12 15:52:10', first_hearing_date: '02/12/2026',
    created_at: '2026-11-12 16:07:11', updated_at: '2026-11-12 16:07:11',
    ...over,
  };
}

async function count(sql, params) {
  return (await pool.query(sql, params)).rows[0].n;
}

module.exports = { TEST_SCHEMA, resetSchema, loadUsers, fileRouter, memorySource, hcRecord, count, pool };
