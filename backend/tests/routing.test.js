// Respondent-based routing. Pure tests (no database), including a run over the real historical data.
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const config = require('../config');
const { readCsv } = require('../utils/csv');
const { fileRouter } = require('./helpers');

const { router, aliases, normalizeName } = fileRouter();
const r1 = (text) => router.route(text);

test('exact department name in R-1', () => {
  const r = r1('R-1 The Secretary to Government, Public Works Department, Secretariat, Chennai 600 009; R-2 The Tahsildar, Attur');
  assert.equal(r.routed, true);
  assert.equal(r.departmentName, 'Public Works');
  assert.equal(r.method, 'EXACT');
});

test("WP/47321/2026: 'Public (Services.B) Dept.' routes to Public (the old regex returned nothing)", () => {
  const r = r1('R-1 The Secretary to Government, Public (Services.B) Dept., Secretariat, Chennai 600 009; R-2 The Tahsildar, Hosur Taluk');
  assert.equal(r.routed, true);
  assert.equal(r.departmentName, 'Public');
});

test('verified alias, ampersand, case and "Department of X"', () => {
  assert.equal(r1('R-1 The Principal Secretary to Government, Home Department, Secretariat, Chennai').departmentName, 'Home, Prohibition and Excise');
  assert.equal(r1('R-1 The Secretary to Government, Municipal Administration & Water Supply Department, Secretariat').departmentName, 'Municipal Administration and Water Supply');
  assert.equal(r1('R-1 The Secretary to Government, HUMAN RESOURCE MANAGEMENT Department, Secretariat').departmentName, 'Human Resource Management');
  assert.equal(r1('R-1 The Secretary to Government, Department of Micro, Small and Medium Enterprises, Secretariat, Chennai').departmentName, 'Micro, Small and Medium Enterprises');
});

test('small typos are matched to the single closest department', () => {
  const r = r1('R-1 The Secretary to Government, Pbulic Department, Secretariat, Chennai');
  assert.equal(r.departmentName, 'Public');
  assert.equal(r.method, 'FUZZY');
});

test('field offices route by verified rules', () => {
  assert.equal(r1('R-1 The District Collector, Salem').departmentName, 'Revenue and Disaster Management');
  assert.equal(r1('R-1 The Tahsildar, Hosur Taluk').departmentName, 'Revenue and Disaster Management');
  assert.equal(r1('R-1 The Commissioner, Attur Municipality; R-2 The Principal Secretary to Government, Water Resources Department').departmentName, 'Municipal Administration and Water Supply');
  assert.equal(r1('R-1 The Inspector of Police, Pollachi Police Station').departmentName, 'Home, Prohibition and Excise');
});

test('non-State R-1 (Union of India) -> first State respondent', () => {
  const r = r1('R-1 Union of India, rep. by its Secretary, Ministry of Home Affairs, New Delhi; R-2 The Secretary to Government, Agriculture and Farmers Welfare Department, Secretariat, Chennai');
  assert.equal(r.departmentName, 'Agriculture and Farmers Welfare');
  assert.equal(r.confidence, 'MEDIUM');
});

test('unknown or ambiguous respondents go to manual review, never dropped', () => {
  const a = r1('R-1 The Secretary to Government, Space Exploration Department, Secretariat, Chennai');
  assert.equal(a.routed, false);
  assert.match(a.reason, /not a known department/);
  const b = r1('R-1 The District Supply Officer, Theni');
  assert.equal(b.routed, false);
  assert.match(b.reason, /not recognised/);
  assert.equal(r1('').routed, false);
});

test('alias seed file: alias_normalized matches the normaliser used at runtime', () => {
  for (const a of aliases) assert.equal(normalizeName(a.alias), a.norm, a.alias);
});

test('HISTORICAL DATA: router agrees with every routing decision in ccms_cases.csv', () => {
  const rows = readCsv(path.join(config.paths.data, 'ccms_cases.csv'));
  let agree = 0;
  const disagreements = [];
  let unrouted = 0;
  for (const row of rows) {
    const r = r1(row.respondents);
    if (!r.routed) unrouted++;
    if (!row.routed_department || !r.routed) continue;
    if (r.departmentName === row.routed_department) agree++;
    else disagreements.push([row.case_id, row.routed_department, r.departmentName]);
  }
  assert.deepEqual(disagreements.slice(0, 5), [], 'router must not contradict the CCMS cell / legacy routing');
  assert.ok(agree >= 6400, `expected >= 6400 agreements, got ${agree}`);
  // The old job left 1,256 rows unrouted (Phase 1). The new router must do far better.
  assert.ok(unrouted < 50, `unrouted rows: ${unrouted}`);
});

test('HISTORICAL DATA: labelled e-filings - no non-State filing is routed, State filings mostly routed correctly', () => {
  const rows = readCsv(path.join(config.paths.data, 'ai', 'efilings_labelled.csv'));
  let falsePositives = 0;
  let correct = 0;
  let wrong = 0;
  let stateTotal = 0;
  for (const row of rows) {
    const r = r1(row.respondents);
    if (row.is_state_respondent === 'N') {
      if (r.routed) falsePositives++;
      continue;
    }
    stateTotal++;
    if (r.routed) (r.departmentName === row.answering_department ? correct++ : wrong++);
  }
  assert.equal(falsePositives, 0);
  assert.equal(wrong, 0);
  assert.ok(correct / stateTotal > 0.95, `correct ${correct}/${stateTotal}`);
});
