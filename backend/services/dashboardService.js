// Dashboard numbers - every value is computed from the database at request time (nothing hard-coded).
const config = require('../config');
const { query } = require('../config/db');

// HISTORICAL stage delays: legacy CCMS primary rows (one per case, never edited by the new app)
// joined to the High Court timestamps. New-app workflow events are NOT mixed in.
// For each stage only cases with BOTH timestamps count; cases that never reached the stage are
// reported as "not reached", never as zero. Officer login time is NOT used as "case viewed".
const HISTORICAL_STAGES = [
  { key: 'filing_to_marking', label: 'E-filing → Registry marks government case', from: 'c.efiled_at', to: 'c.marked_govt_at', source: 'hc_middleware_cases.csv' },
  { key: 'availability_to_ingestion', label: 'Available in HC middleware → received in CCMS', from: 'c.hc_created_at', to: 'l.received_at', source: 'hc_middleware_cases.csv + ccms_cases.csv' },
  { key: 'ingestion_to_routing', label: 'Received in CCMS → routed to department', from: 'l.received_at', to: 'l.routed_at', source: 'ccms_cases.csv' },
  { key: 'routing_to_assignment', label: 'Routed → nodal officer assigns ASO', from: 'l.routed_at', to: 'l.admin_actioned_at', source: 'ccms_cases.csv' },
  { key: 'assignment_to_counter', label: 'ASO assigned → counter affidavit filed', from: 'l.admin_actioned_at', to: 'l.ca_filed_at', source: 'ccms_cases.csv', note: 'Includes drafting, Under Secretary and Law Department reviews (paper steps are not recorded separately)' },
];

function stageSql(st, i) {
  const ok = `${st.from} IS NOT NULL AND ${st.to} IS NOT NULL AND ${st.to} >= ${st.from}`;
  const days = `extract(epoch FROM (${st.to} - ${st.from})) / 86400`;
  return `SELECT ${i} AS idx,
           count(*) FILTER (WHERE ${ok})::int AS n,
           count(*) FILTER (WHERE ${st.from} IS NOT NULL AND ${st.to} IS NULL)::int AS not_reached,
           count(*) FILTER (WHERE ${st.to} < ${st.from})::int AS inconsistent,
           round((avg(${days}) FILTER (WHERE ${ok}))::numeric, 2) AS avg_days,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ${days}) FILTER (WHERE ${ok}))::numeric, 2) AS median_days
      FROM legacy_ccms_records l JOIN court_cases c ON c.id = l.court_case_id
     WHERE l.is_primary`;
}

async function historicalStageDelays() {
  const r = await query(HISTORICAL_STAGES.map(stageSql).join(' UNION ALL '));
  const by = new Map(r.rows.map((x) => [x.idx, x]));
  return HISTORICAL_STAGES.map((st, i) => {
    const x = by.get(i);
    return {
      key: st.key, stage: st.label, source: st.source, note: st.note || null,
      sample_count: x.n, not_reached: x.not_reached, inconsistent_excluded: x.inconsistent,
      avg_days: x.avg_days === null ? null : Number(x.avg_days),
      median_days: x.median_days === null ? null : Number(x.median_days),
    };
  });
}

// Stages the data cannot measure - shown on the dashboard instead of a made-up number.
const UNAVAILABLE_METRICS = [
  { stage: 'ASO actually opened the case', reason: 'Legacy aso_first_viewed_at is only the ASO\'s next login, not proof the case was opened. The rebuilt CCMS records real "Opened by ASO" events from now on.' },
  { stage: 'Under Secretary review / Law Department review', reason: 'Done on paper; no timestamps exist. They are inside "ASO assigned → counter filed".' },
  { stage: 'Registry tick vs. save time', reason: 'Only one marking timestamp exists, and it is recorded before the record reaches the middleware (median about 2 min, up to 90 min).' },
];

// The previous vendor's fetch log (ccms-case-study/logs/ccms_fetch.log), parsed once.
let legacyLogCache = null;
function legacyFetchLog() {
  if (legacyLogCache) return legacyLogCache;
  const fs = require('fs');
  const path = require('path');
  const result = { available: false, runs: 0, failed: 0, manual_syncs: 0 };
  try {
    const text = fs.readFileSync(path.join(config.paths.pack, 'logs', 'ccms_fetch.log'), 'utf8');
    result.available = true;
    result.runs = (text.match(/fetch start window=/g) || []).length;
    result.failed = (text.match(/ERROR fetch failed/g) || []).length;
    result.manual_syncs = (text.match(/manual full sync done/g) || []).length;
  } catch { /* log not present */ }
  legacyLogCache = result;
  return result;
}

// Historical (old CCMS) numbers - kept apart from the current rebuilt-system numbers.
async function historical() {
  const h = (await query(`
    SELECT (SELECT count(*)::int FROM court_cases) AS hc_cases_now_in_ccms,
           (SELECT count(*)::int FROM legacy_ccms_records) AS legacy_records,
           (SELECT count(DISTINCT court_case_id)::int FROM legacy_ccms_records) AS legacy_unique_cases,
           (SELECT count(*)::int FROM legacy_ccms_records WHERE NOT is_primary) AS legacy_duplicate_records,
           (SELECT count(*)::int FROM court_cases WHERE legacy_record_count > 1) AS legacy_duplicate_cases,
           (SELECT count(*)::int FROM court_cases WHERE has_assignment_conflict) AS legacy_assignment_conflicts,
           (SELECT count(*)::int FROM court_cases WHERE received_via IN ('AUTO_FETCH','RECONCILIATION')) AS missing_in_legacy_recovered,
           (SELECT count(*)::int FROM legacy_ccms_records WHERE is_primary AND routed_department IS NULL) AS legacy_not_decided,
           (SELECT count(*)::int FROM legacy_ccms_records WHERE hearing_date_wrong) AS legacy_wrong_hearing_dates,
           (SELECT count(*)::int FROM legacy_ccms_records WHERE petitioner_truncated) AS legacy_truncated_names,
           (SELECT count(*)::int FROM legacy_ccms_records l JOIN court_cases c ON c.id = l.court_case_id
             WHERE l.is_primary AND l.received_at::date > c.first_hearing_date) AS legacy_received_after_first_hearing`)).rows[0];
  return { ...h, legacy_fetch_log: legacyFetchLog() };
}

async function summary() {
  const totals = (await query(`
    SELECT count(*)::int AS total_cases,
           count(*) FILTER (WHERE status = 'RECEIVED')::int AS received,
           count(*) FILTER (WHERE status = 'WITH_DEPARTMENT')::int AS with_department,
           count(*) FILTER (WHERE status = 'WITH_ASO')::int AS with_aso,
           count(*) FILTER (WHERE status = 'COUNTER_FILED')::int AS counter_filed,
           count(*) FILTER (WHERE status <> 'COUNTER_FILED')::int AS pending,
           count(*) FILTER (WHERE status IN ('RECEIVED','WITH_DEPARTMENT'))::int AS not_with_an_aso,
           count(*) FILTER (WHERE status = 'WITH_DEPARTMENT' AND rejected_by_section_at IS NOT NULL
                              AND (reassigned_at IS NULL OR reassigned_at < rejected_by_section_at))::int AS rejected_awaiting_admin,
           count(*) FILTER (WHERE status <> 'COUNTER_FILED' AND first_hearing_date
                              BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date AND (now() AT TIME ZONE 'Asia/Kolkata')::date + 7)::int AS hearing_within_7_days,
           count(*) FILTER (WHERE status IN ('RECEIVED','WITH_DEPARTMENT') AND first_hearing_date
                              BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date AND (now() AT TIME ZONE 'Asia/Kolkata')::date + 7)::int AS hearing_within_7_days_no_aso,
           count(*) FILTER (WHERE ca_due_date IS NOT NULL AND ca_filed_at IS NOT NULL AND ca_filed_at::date > ca_due_date)::int AS counter_filed_late,
           count(*) FILTER (WHERE ca_due_date IS NOT NULL AND ca_filed_at IS NOT NULL)::int AS counter_filed_with_due_date,
           count(*) FILTER (WHERE ca_due_date IS NOT NULL AND ca_filed_at IS NULL AND ca_due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS counter_overdue_open,
           count(*) FILTER (WHERE legacy_record_count > 1)::int AS legacy_duplicate_cases,
           count(*) FILTER (WHERE has_assignment_conflict)::int AS legacy_assignment_conflicts,
           count(*) FILTER (WHERE received_via IN ('AUTO_FETCH','RECONCILIATION'))::int AS received_by_new_ingestion
      FROM court_cases`)).rows[0];

  const routing = (await query(`
    SELECT coalesce(routing_method, 'NONE') AS method, count(*)::int AS cases FROM court_cases GROUP BY 1 ORDER BY 2 DESC`)).rows;

  const byDepartment = (await query(`
    SELECT d.id, d.name,
           count(c.id)::int AS total,
           count(c.id) FILTER (WHERE c.status = 'WITH_DEPARTMENT')::int AS with_department,
           count(c.id) FILTER (WHERE c.status = 'WITH_ASO')::int AS with_aso,
           count(c.id) FILTER (WHERE c.status = 'COUNTER_FILED')::int AS counter_filed,
           count(c.id) FILTER (WHERE c.status <> 'COUNTER_FILED' AND c.first_hearing_date
                                 BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date AND (now() AT TIME ZONE 'Asia/Kolkata')::date + 7)::int AS hearing_within_7_days
      FROM departments d LEFT JOIN court_cases c ON c.department_id = d.id
     GROUP BY d.id, d.name ORDER BY total DESC, d.name`)).rows;

  const ingestion = (await query(`
    SELECT (SELECT row_to_json(r) FROM (SELECT id, trigger, status, started_at, finished_at, fetched, inserted, updated, error_message
                                          FROM fetch_runs ORDER BY id DESC LIMIT 1) r) AS last_run,
           (SELECT last_until FROM fetch_checkpoints WHERE source = 'hc_middleware') AS checkpoint,
           (SELECT count(*)::int FROM fetch_runs WHERE status = 'FAILED' AND started_at > now() - interval '24 hours') AS failed_runs_24h,
           (SELECT count(*)::int FROM fetch_runs WHERE status = 'SUCCESS') AS successful_runs,
           (SELECT count(*)::int FROM fetch_runs WHERE status = 'FAILED') AS failed_runs`)).rows[0];

  const legacyQuality = (await query(`
    SELECT count(*)::int AS legacy_rows,
           count(*) FILTER (WHERE NOT is_primary)::int AS duplicate_rows,
           count(*) FILTER (WHERE hearing_date_wrong)::int AS wrong_hearing_dates_corrected,
           count(*) FILTER (WHERE petitioner_truncated)::int AS truncated_names_corrected,
           count(*) FILTER (WHERE case_no_stale)::int AS stale_case_numbers_corrected
      FROM legacy_ccms_records`)).rows[0];

  const watch = (await query(`
    SELECT c.id, c.case_no, c.sr_no, c.petitioner_name, c.status, d.name AS department, c.current_aso_id, c.efiled_at, c.ca_due_date,
           c.first_hearing_date, c.received_at, c.received_via, c.routing_method, c.routing_note,
           (c.first_hearing_date - (now() AT TIME ZONE 'Asia/Kolkata')::date) AS days_to_hearing
      FROM court_cases c LEFT JOIN departments d ON d.id = c.department_id
     WHERE c.case_no = ANY($1) OR c.previous_case_nos && $1`, [config.watchCases])).rows;

  return {
    generated_at: new Date().toISOString(),
    totals,
    historical: await historical(),
    historical_stage_delays: await historicalStageDelays(),
    unavailable_metrics: UNAVAILABLE_METRICS,
    routing_methods: routing,
    by_department: byDepartment,
    ingestion,
    legacy_data_quality: legacyQuality,
    watch_cases: watch.map((w) => ({ ...w, phase1: require('./caseService').phase1Analysis(w.case_no) })),
    watch_case_numbers: config.watchCases,
  };
}

module.exports = { summary, historical, historicalStageDelays, HISTORICAL_STAGES };
