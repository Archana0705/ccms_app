// Tests against the REAL case-study data (schema ccms_test).
process.env.PGSCHEMA = 'ccms_test';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { resetSchema, loadUsers, count, pool } = require('./helpers');
const { importHistorical } = require('../database/import-historical');
const ingestion = require('../services/ingestionService');
const { createCsvSource } = require('../services/hcSource');
const { readCsv } = require('../utils/csv');
const { parseIst, formatIstMinute } = require('../utils/dates');

const SNAPSHOT = parseIst('2026-11-24 09:00');
const fast = { maxAttempts: 3, retryDelayMs: 0 };

test.after(() => pool.end());

test('import of the historical pack matches the Phase 1 analysis and is idempotent', async () => {
  await resetSchema();
  const first = await importHistorical({ quiet: true });
  const c = first.counts;
  // Numbers from analysis/metrics.json
  assert.equal(c.court_cases_from_legacy, 6179);
  assert.equal(c.legacy_ccms_rows_in_file, 6528);
  assert.equal(c.legacy_duplicate_groups, 341);
  assert.equal(c.legacy_duplicate_extra_rows, 349);
  assert.equal(c.legacy_assignment_conflicts, 259);
  assert.equal(c.hc_records_never_received_by_legacy_ccms, 19);
  assert.equal(first.corrections.hearing_date_wrong, 1140);
  assert.equal(first.corrections.petitioner_truncated, 1593);
  assert.equal(first.corrections.case_no_stale, 209);

  assert.equal(await count('SELECT count(*)::int AS n FROM departments'), 38);
  assert.equal(await count('SELECT count(*)::int AS n FROM users WHERE NOT is_demo'), 213);
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 6179);
  assert.equal(await count('SELECT count(*)::int AS n FROM legacy_ccms_records'), 6528);
  assert.equal(await count('SELECT count(DISTINCT sr_no)::int AS n FROM court_cases'), 6179);
  // conflicting assignments are preserved (inactive), never deleted
  assert.ok(await count(`SELECT count(*)::int AS n FROM case_assignments WHERE end_reason = 'LEGACY_DUPLICATE_RECORD'`) >= 259);

  const second = await importHistorical({ quiet: true });
  assert.deepEqual(second.counts.inserted_this_run, { court_cases: 0, legacy_ccms_records: 0, case_assignments: 0, case_status_history: 0 });
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 6179);
});

test('ingestion after import recovers the 19 missing cases, routes WP/47321/2026, and a second run adds nothing', async () => {
  // Continues from the previous test's import (same schema).
  const source = createCsvSource();
  const r1 = await ingestion.runIngestion({ ...fast, source, now: SNAPSHOT, lookbackHours: 24 });
  assert.equal(r1.status, 'SUCCESS');
  assert.equal(r1.inserted, 19, 'the 19 cases legacy CCMS never received');
  const r2 = await ingestion.runIngestion({ ...fast, source, now: SNAPSHOT, lookbackHours: 24 });
  assert.equal(r2.inserted, 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 6198);

  const report = await ingestion.reconciliationReport({ ...fast, source, now: SNAPSHOT });
  assert.equal(report.hc_total, 6198);
  assert.equal(report.missing_in_ccms_count, 0);
  assert.equal(report.case_no_mismatch_count, 0);
  assert.equal(report.hearing_date_mismatch_count, 0);

  const s = (await pool.query(`
    SELECT c.status, d.name AS dept, c.received_via, c.first_hearing_date, c.routing_method
      FROM court_cases c LEFT JOIN departments d ON d.id = c.department_id WHERE c.case_no = 'WP/47321/2026'`)).rows[0];
  assert.equal(s.received_via, 'LEGACY_MANUAL_SYNC');
  assert.equal(s.status, 'WITH_DEPARTMENT', 'was "Not Decided" in legacy CCMS');
  assert.equal(s.dept, 'Public');
  assert.equal(s.first_hearing_date, '2026-11-25');
  const events = (await pool.query(`SELECT h.event FROM case_status_history h JOIN court_cases c ON c.id = h.court_case_id
                                     WHERE c.case_no = 'WP/47321/2026' ORDER BY h.occurred_at, h.id`)).rows.map((e) => e.event);
  assert.deepEqual(events, ['RECEIVED', 'ROUTED']);
});

// Failed run windows in November, from the vendor's own log (UTC log time -> IST window).
function failedWindowsFromLog() {
  const lines = fs.readFileSync(path.join(config.paths.pack, 'logs', 'ccms_fetch.log'), 'utf8').split('\n');
  const failed = new Set();
  let lastUntil = null;
  for (const l of lines) {
    const w = /fetch start window=\(\S+, (\S+)\]/.exec(l);
    if (w) lastUntil = w[1];
    if (l.includes('ERROR fetch failed') && lastUntil) failed.add(lastUntil);
  }
  return failed;
}

test('REPLAY: November with the real outages from ccms_fetch.log - nothing missing, nothing duplicated', async () => {
  await resetSchema();
  await loadUsers();
  const failed = failedWindowsFromLog();
  const csv = createCsvSource();
  // A source that fails outright (every retry) at the same times the real middleware did.
  let current = null;
  const source = {
    name: 'test',
    async fetchCases(w) {
      if (failed.has(current)) throw new Error('HTTP Error 503: Service Unavailable (replayed from log)');
      return csv.fetchCases(w);
    },
  };
  await pool.query(`INSERT INTO fetch_checkpoints (source, last_until) VALUES ('hc_middleware', '2026-11-01 00:00+05:30')`);

  let t = parseIst('2026-11-01 02:00');
  const end = parseIst('2026-11-24 08:00');
  let failures = 0;
  while (t <= end) {
    current = formatIstMinute(t);
    const r = await ingestion.runIngestion({ ...fast, source, now: t, lookbackHours: 4 });
    if (r.status === 'FAILED') failures++;
    else assert.equal(r.status, 'SUCCESS', JSON.stringify(r));
    t = new Date(t.getTime() + 2 * 3600 * 1000);
  }
  assert.ok(failures >= 10, `expected the November outages to be replayed, got ${failures}`);

  // Every HC record marked in November and present in the middleware by the last run must be stored exactly once.
  const hc = readCsv(config.paths.hcCsv).filter((h) => h.marked_government_case_at > '2026-11-01 00:00:00' && h.created_at <= '2026-11-24 08:00:00');
  const stored = new Set((await pool.query('SELECT sr_no FROM court_cases')).rows.map((r) => r.sr_no));
  const missing = hc.filter((h) => !stored.has(h.sr_no)).map((h) => h.case_no);
  assert.deepEqual(missing, [], 'no case may go missing');
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), stored.size);

  // WP/47321/2026: the old job lost it for 8 days; here it arrives at the first successful run after 16:07
  // (18:00 and 20:00 failed in the log, so 22:00).
  const s = (await pool.query(`SELECT received_at FROM court_cases WHERE sr_no = 'SR/44201/2026'`)).rows[0];
  assert.ok(s, 'WP/47321/2026 must be ingested');
  assert.ok(parseIst(s.received_at) <= parseIst('2026-11-12 22:00'), `received ${s.received_at}`);
});
