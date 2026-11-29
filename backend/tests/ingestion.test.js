// Ingestion reliability tests (database, schema ccms_test, in-memory High Court source).
process.env.PGSCHEMA = 'ccms_test';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resetSchema, loadUsers, memorySource, hcRecord, count, pool } = require('./helpers');
const ingestion = require('../services/ingestionService');
const caseService = require('../services/caseService');
const { parseIst } = require('../utils/dates');

const fast = { maxAttempts: 3, retryDelayMs: 0, lookbackHours: 24 };
const at = (s) => parseIst(s);
const checkpoint = async () =>
  (await pool.query(`SELECT to_char(last_until AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD"T"HH24:MI') AS v FROM fetch_checkpoints`)).rows[0]?.v;
const setCheckpoint = (v) =>
  pool.query(`INSERT INTO fetch_checkpoints (source, last_until) VALUES ('hc_middleware', $1)
              ON CONFLICT (source) DO UPDATE SET last_until = EXCLUDED.last_until`, [v.replace('T', ' ') + '+05:30']);

const recs = [
  hcRecord(),
  hcRecord({ sr_no: 'SR/90002/2026', case_no: 'WMP/90002/2026', case_type: 'WMP', marked_government_case_at: '2026-11-12 10:00:00', created_at: '2026-11-12 10:02:00', updated_at: '2026-11-12 10:02:00',
    respondents: 'R-1 The District Collector, Salem' }),
  hcRecord({ sr_no: 'SR/90003/2026', case_no: 'WP/90003/2026', marked_government_case_at: '2026-11-12 11:00:00', created_at: '2026-11-12 11:01:00', updated_at: '2026-11-12 11:01:00',
    respondents: 'R-1 The Secretary to Government, Space Exploration Department, Secretariat' }),
];

test.before(async () => {
  await resetSchema();
  await loadUsers();
});
test.after(() => pool.end());

test.beforeEach(async () => {
  await pool.query('TRUNCATE case_status_history, case_assignments, legacy_ccms_records, court_cases, fetch_checkpoints, fetch_runs RESTART IDENTITY CASCADE');
  await setCheckpoint('2026-11-12T08:00');
});

test('repeated ingestion (and middleware re-sends) never creates duplicates', async () => {
  const source = memorySource(recs, { resend: true });
  const first = await ingestion.runIngestion({ ...fast, source, now: at('2026-11-12 18:00') });
  assert.equal(first.status, 'SUCCESS');
  assert.equal(first.inserted, 3);
  const second = await ingestion.runIngestion({ ...fast, source, now: at('2026-11-12 20:00') });
  assert.equal(second.status, 'SUCCESS');
  assert.equal(second.inserted, 0);
  assert.equal(second.unchanged, 3);
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 3);
  // the database itself refuses a second row for the same SR number
  await assert.rejects(pool.query(`INSERT INTO court_cases (sr_no, cnr, case_no, case_type, court, received_at, received_via, status)
                                   VALUES ('SR/90001/2026','x','x','WP','Madras',now(),'AUTO_FETCH','RECEIVED')`), /duplicate key/);
});

test('failed fetch: retries, records FAILED, keeps the checkpoint; next run recovers the cases', async () => {
  const failing = memorySource(recs, { failTimes: 3 }); // all 3 attempts fail
  const r1 = await ingestion.runIngestion({ ...fast, source: failing, now: at('2026-11-12 18:00') });
  assert.equal(r1.status, 'FAILED');
  assert.equal(r1.attempts, 3);
  assert.equal(await checkpoint(), '2026-11-12T08:00', 'checkpoint must not move after a failure');
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 0);
  const run = (await pool.query('SELECT status, attempts, error_message FROM fetch_runs WHERE id = $1', [r1.runId])).rows[0];
  assert.equal(run.status, 'FAILED');
  assert.match(run.error_message, /503/);

  const r2 = await ingestion.runIngestion({ ...fast, source: memorySource(recs), now: at('2026-11-12 20:00') });
  assert.equal(r2.status, 'SUCCESS');
  assert.equal(r2.inserted, 3, 'cases from the failed window are recovered by the next run');
  assert.equal(await checkpoint(), '2026-11-12T20:00');
});

test('a transient failure is retried within the same run', async () => {
  const flaky = memorySource(recs, { failTimes: 1 });
  const r = await ingestion.runIngestion({ ...fast, source: flaky, now: at('2026-11-12 18:00') });
  assert.equal(r.status, 'SUCCESS');
  assert.equal(r.attempts, 2);
  assert.equal(r.inserted, 3);
});

test('checkpoint is never advanced past records that were not stored (processing error -> rollback)', async () => {
  const bad = [...recs, { ...hcRecord({ sr_no: '' }), marked_government_case_at: '2026-11-12 12:00:00' }];
  const r = await ingestion.runIngestion({ ...fast, source: memorySource(bad), now: at('2026-11-12 18:00') });
  assert.equal(r.status, 'FAILED');
  assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 0, 'whole batch rolled back');
  assert.equal(await checkpoint(), '2026-11-12T08:00');
});

test("back-dated mark time (WP/47321's failure): invisible at 16:00, picked up by the next run's look-back", async () => {
  // marked 15:52 but only created in the middleware at 16:07 - exactly Mr. Senthil's case
  const src = memorySource([hcRecord()]);
  await setCheckpoint('2026-11-12T14:00');
  const at16 = await ingestion.runIngestion({ ...fast, source: src, now: at('2026-11-12 16:00') });
  assert.equal(at16.inserted, 0, 'not in the middleware yet at 16:00');
  const at18 = await ingestion.runIngestion({ ...fast, source: src, now: at('2026-11-12 18:00') });
  assert.equal(at18.inserted, 1, 'old job skipped it forever; the overlapping window finds it');
  const c = (await pool.query(`SELECT c.status, d.name FROM court_cases c JOIN departments d ON d.id = c.department_id WHERE sr_no = 'SR/90001/2026'`)).rows[0];
  assert.deepEqual(c, { status: 'WITH_DEPARTMENT', name: 'Public' });
});

test('fields are stored correctly: strict dd/mm/yyyy date and full Tamil name', async () => {
  await ingestion.runIngestion({ ...fast, source: memorySource(recs), now: at('2026-11-12 18:00') });
  const c = (await pool.query(`SELECT first_hearing_date, petitioner_name FROM court_cases WHERE sr_no = 'SR/90001/2026'`)).rows[0];
  assert.equal(c.first_hearing_date, '2026-12-02'); // the old job stored 2026-02-12
  assert.equal(c.petitioner_name, 'நா. ராஜேஸ்வரி'); // the old job stored 'நா. ராஜேஸ்வ'
});

test('unmatched respondents land in the manual review queue (not dropped)', async () => {
  await ingestion.runIngestion({ ...fast, source: memorySource(recs), now: at('2026-11-12 18:00') });
  const c = (await pool.query(`SELECT status, department_id, routing_method, routing_note FROM court_cases WHERE sr_no = 'SR/90003/2026'`)).rows[0];
  assert.equal(c.status, 'RECEIVED');
  assert.equal(c.department_id, null);
  assert.equal(c.routing_method, 'NONE');
  assert.match(c.routing_note, /Space Exploration/);
});

test('overlapping runs are prevented by the advisory lock', async () => {
  const holder = await pool.connect();
  try {
    await holder.query('SELECT pg_advisory_lock($1)', [ingestion.LOCK_KEY]);
    const r = await ingestion.runIngestion({ ...fast, source: memorySource(recs), now: at('2026-11-12 18:00') });
    assert.equal(r.status, 'SKIPPED');
    assert.equal(await count('SELECT count(*)::int AS n FROM court_cases'), 0);
  } finally {
    await holder.query('SELECT pg_advisory_unlock($1)', [ingestion.LOCK_KEY]);
    holder.release();
  }
});

test('re-ingestion keeps officer assignment and workflow status; HC renumbering is applied', async () => {
  // First seen under its SR number (case_no not yet assigned), routed to Public automatically
  const early = hcRecord({ updated_at: '2026-11-14 10:00:00' }); // renumbered on 14 Nov
  const src = memorySource([early]);
  await ingestion.runIngestion({ ...fast, source: src, now: at('2026-11-12 18:00') });
  const before = (await pool.query(`SELECT id, case_no, status FROM court_cases`)).rows[0];
  assert.equal(before.case_no, 'SR/90001/2026');

  const admin = { sub: 'U1133', role: 'DEPT_ADMIN', dept: (await pool.query(`SELECT id FROM departments WHERE name = 'Public'`)).rows[0].id };
  await caseService.assignCase(admin, before.id, { aso_user_id: 'U1134' });

  await setCheckpoint('2026-11-14T08:00');
  const r = await ingestion.runIngestion({ ...fast, source: src, now: at('2026-11-14 12:00') });
  assert.equal(r.updated, 1);
  const after = (await pool.query(`SELECT case_no, previous_case_nos, status, current_aso_id FROM court_cases WHERE id = $1`, [before.id])).rows[0];
  assert.equal(after.case_no, 'WP/90001/2026');
  assert.deepEqual(after.previous_case_nos, ['SR/90001/2026']);
  assert.equal(after.status, 'WITH_ASO');
  assert.equal(after.current_aso_id, 'U1134');
  assert.equal(await count(`SELECT count(*)::int AS n FROM case_assignments WHERE court_case_id = $1 AND is_active`, [before.id]), 1);
  assert.equal(await count(`SELECT count(*)::int AS n FROM case_status_history WHERE court_case_id = $1 AND event = 'CASE_NO_CHANGED'`, [before.id]), 1);
});

test('reconciliation reports missing cases and recovers them', async () => {
  // Pretend the incremental job only ever saw one record
  await ingestion.runIngestion({ ...fast, source: memorySource([recs[1]]), now: at('2026-11-12 18:00') });
  const full = memorySource(recs);
  const report = await ingestion.reconciliationReport({ ...fast, source: full, now: at('2026-11-13 09:00') });
  assert.equal(report.hc_total, 3);
  assert.equal(report.missing_in_ccms_count, 2);
  assert.deepEqual(report.missing_in_ccms.map((m) => m.sr_no).sort(), ['SR/90001/2026', 'SR/90003/2026']);

  const fix = await ingestion.runReconciliation({ ...fast, source: full, now: at('2026-11-13 09:00') });
  assert.equal(fix.status, 'SUCCESS');
  assert.equal(fix.inserted, 2);
  assert.equal(await count(`SELECT count(*)::int AS n FROM court_cases WHERE received_via = 'RECONCILIATION'`), 2);
  const after = await ingestion.reconciliationReport({ ...fast, source: full, now: at('2026-11-13 09:00') });
  assert.equal(after.missing_in_ccms_count, 0);
});

test('workflow: allowed transitions, role and department checks, history kept', async () => {
  await ingestion.runIngestion({ ...fast, source: memorySource(recs), now: at('2026-11-12 18:00') });
  const id = (await pool.query(`SELECT id FROM court_cases WHERE sr_no = 'SR/90001/2026'`)).rows[0].id; // with Public
  const pub = (await pool.query(`SELECT id FROM departments WHERE name = 'Public'`)).rows[0].id;
  const admin = { sub: 'U1133', role: 'DEPT_ADMIN', dept: pub };
  const otherAdmin = { sub: 'U1000', role: 'DEPT_ADMIN', dept: 1 };
  const aso = { sub: 'U1134', role: 'SECTION_ASO', dept: pub };
  const cell = { sub: 'U0001', role: 'CCMS_CELL', dept: null };

  await assert.rejects(caseService.assignCase(otherAdmin, id, { aso_user_id: 'U1134' }), { status: 403 });
  await assert.rejects(caseService.assignCase(admin, id, { aso_user_id: 'U1001' }), { status: 422 }); // ASO of another department
  await assert.rejects(caseService.updateStatus(admin, id, { status: 'COUNTER_FILED' }), { status: 422 }); // must be WITH_ASO first
  await assert.rejects(caseService.routeCase(admin, id, { department_id: 1 }), { status: 403 }); // only the cell routes

  await caseService.assignCase(admin, id, { aso_user_id: 'U1134' });
  await assert.rejects(caseService.updateStatus(aso, id, { status: 'WITH_DEPARTMENT' }), { status: 422 }); // note required
  await caseService.updateStatus(aso, id, { status: 'WITH_DEPARTMENT', note: 'Not our subject' }); // section rejects
  await caseService.assignCase(admin, id, { aso_user_id: 'U1135' });
  await assert.rejects(caseService.updateStatus(aso, id, { status: 'COUNTER_FILED' }), { status: 403 }); // no longer U1134's case
  await caseService.updateStatus({ ...aso, sub: 'U1135' }, id, { status: 'COUNTER_FILED' });
  await assert.rejects(caseService.updateStatus(cell, id, { status: 'WITH_ASO' }), { status: 422 }); // COUNTER_FILED is final

  const asg = (await pool.query(`SELECT aso_user_id, is_active, end_reason FROM case_assignments WHERE court_case_id = $1 ORDER BY id`, [id])).rows;
  assert.deepEqual(asg, [
    { aso_user_id: 'U1134', is_active: false, end_reason: 'REJECTED_BY_SECTION' },
    { aso_user_id: 'U1135', is_active: true, end_reason: null },
  ]);
  const events = (await pool.query(`SELECT event FROM case_status_history WHERE court_case_id = $1 ORDER BY id`, [id])).rows.map((e) => e.event);
  assert.deepEqual(events, ['RECEIVED', 'ROUTED', 'ASSIGNED', 'REJECTED_BY_SECTION', 'REASSIGNED', 'COUNTER_FILED']);
});
