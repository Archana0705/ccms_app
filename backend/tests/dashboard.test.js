// Phase 6: hearing-alert rules (pure) and stage delays checked against an independent
// recomputation from the original CSV files (real data, schema ccms_test).
process.env.PGSCHEMA = 'ccms_test';
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const config = require('../config');
const { resetSchema, pool } = require('./helpers');
const { importHistorical } = require('../database/import-historical');
const dashboard = require('../services/dashboardService');
const alerts = require('../services/hearingAlertService');
const { readCsv } = require('../utils/csv');

test.after(() => pool.end());

// ---------- hearing alert rules (no database)
test('alert rules: overdue, critical, high, unassigned, none', () => {
  const c = (days, status = 'WITH_ASO', hasAso = true) => alerts.classify({ days, status, hasAso });
  assert.equal(c(-1).priority, 'OVERDUE');
  assert.equal(c(0).priority, 'CRITICAL');
  assert.equal(c(1).priority, 'CRITICAL');
  assert.equal(c(2).priority, 'HIGH');
  assert.equal(c(3).priority, 'HIGH');
  assert.equal(c(4), null); // assigned, not urgent
  assert.equal(c(10, 'WITH_DEPARTMENT', false).priority, 'UNASSIGNED');
  assert.equal(c(31, 'WITH_DEPARTMENT', false), null); // beyond the 30-day horizon
  assert.equal(c(1, 'WITH_DEPARTMENT', false).unassigned, true); // critical AND flagged unassigned
  assert.equal(c(0, 'COUNTER_FILED'), null); // counter filed never alerts
  assert.equal(c(null), null); // missing hearing date is not guessed
});

test('IST date handling', () => {
  // 20:00 UTC on 28 Nov is already 29 Nov in IST
  assert.equal(alerts.todayIst(new Date('2026-11-28T20:00:00Z')), '2026-11-29');
  assert.equal(alerts.todayIst(new Date('2026-11-28T18:00:00Z')), '2026-11-28');
  assert.equal(alerts.daysBetween('2026-11-24', '2026-11-25'), 1);
  assert.equal(alerts.daysBetween('2026-11-29', '2026-11-25'), -4);
});

// ---------- real data
function median(v) {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const ist = (t) => Date.parse(t.replace(' ', 'T') + '+05:30');

test('HISTORICAL DATA: stage delays match an independent computation from the CSV files', async () => {
  await resetSchema();
  await importHistorical({ quiet: true });
  const stages = Object.fromEntries((await dashboard.historicalStageDelays()).map((s) => [s.key, s]));

  // primary legacy row per case = earliest received_at (tie: lowest case_id), as in Phase 1
  const hc = readCsv(config.paths.hcCsv);
  const byCaseNo = new Map(hc.map((h) => [h.case_no, h]));
  const bySr = new Map(hc.map((h) => [h.sr_no, h]));
  const groups = new Map();
  for (const r of readCsv(path.join(config.paths.data, 'ccms_cases.csv'))) {
    const h = byCaseNo.get(r.case_no) || bySr.get(r.case_no);
    const prev = groups.get(h.sr_no);
    if (!prev || r.received_at < prev.r.received_at || (r.received_at === prev.r.received_at && +r.case_id < +prev.r.case_id)) groups.set(h.sr_no, { r, h });
  }
  const rows = [...groups.values()];
  const days = (a, b) => (ist(b) - ist(a)) / 86400000;

  const filing = rows.map(({ h }) => days(h.efiled_at, h.marked_government_case_at));
  assert.equal(stages.filing_to_marking.sample_count, filing.length);
  assert.ok(Math.abs(stages.filing_to_marking.median_days - median(filing)) < 0.01);

  const routed = rows.filter(({ r }) => r.routed_at && r.admin_actioned_at).map(({ r }) => days(r.routed_at, r.admin_actioned_at));
  assert.equal(stages.routing_to_assignment.sample_count, routed.length);
  assert.ok(Math.abs(stages.routing_to_assignment.avg_days - routed.reduce((a, b) => a + b, 0) / routed.length) < 0.01);

  // missing timestamps are "not reached", never zero
  const notFiled = rows.filter(({ r }) => r.admin_actioned_at && !r.ca_filed_at).length;
  assert.equal(stages.assignment_to_counter.not_reached, notFiled);
  assert.equal(stages.assignment_to_counter.sample_count, rows.filter(({ r }) => r.admin_actioned_at && r.ca_filed_at).length);
  assert.equal(stages.ingestion_to_routing.not_reached, rows.filter(({ r }) => !r.routed_at).length);
});

test('HISTORICAL DATA: historical metrics and hearing alerts (role-scoped)', async () => {
  // continues on the imported data from the previous test
  const h = await dashboard.historical();
  assert.equal(h.legacy_records, 6528);
  assert.equal(h.legacy_unique_cases, 6179);
  assert.equal(h.legacy_duplicate_records, 349);
  assert.equal(h.legacy_fetch_log.failed, 151);

  const cell = await alerts.listAlerts({ role: 'CCMS_CELL', sub: 'U0001' }, { as_of: '2026-11-24', page_size: 10000 });
  const senthil = cell.items.find((x) => x.case_no === 'WP/47321/2026');
  // Not Decided in legacy -> no department, hearing 25 Nov: critical and unassigned on the snapshot day
  assert.equal(senthil.priority, 'CRITICAL');
  assert.equal(senthil.unassigned, true);
  assert.ok(cell.items.every((x) => x.status !== 'COUNTER_FILED'));

  const pub = (await pool.query("SELECT id FROM departments WHERE name = 'Public'")).rows[0].id;
  const admin = await alerts.listAlerts({ role: 'DEPT_ADMIN', sub: 'U1133', dept: pub }, { as_of: '2026-11-24', page_size: 10000 });
  assert.ok(admin.items.length > 0 && admin.items.every((x) => x.department_id === pub));
  const aso = await alerts.listAlerts({ role: 'SECTION_ASO', sub: 'U1134', dept: pub }, { as_of: '2026-11-24', page_size: 10000 });
  assert.ok(aso.items.every((x) => x.current_aso_id === 'U1134'));
  await assert.rejects(alerts.listAlerts({ role: 'CCMS_CELL' }, { as_of: '24-11-2026' }), { status: 422 });
});
