// In-app hearing alerts (no SMS / email / WhatsApp). Rules, evaluated in IST on date-only hearing dates:
//   OVERDUE     hearing date has passed (days < 0) and counter not filed -> officer review
//   CRITICAL    hearing today or tomorrow (days 0-1, "within 24 hours" for date-only records) and counter not filed
//   HIGH        hearing in 2-3 days and counter not filed
//   UNASSIGNED  upcoming hearing (within 30 days) and no ASO assigned  (also shown as a flag on the rows above)
// Cases with COUNTER_FILED never alert. Missing hearing dates are counted, not guessed.
const { query } = require('../config/db');
const { scopeSql } = require('./caseService');
const { AppError } = require('../utils/errors');

const UNASSIGNED_HORIZON_DAYS = 30;
const PRIORITY_ORDER = ['CRITICAL', 'HIGH', 'OVERDUE', 'UNASSIGNED'];

// Today's date in IST as 'YYYY-MM-DD' (the server may run in UTC).
function todayIst(now = new Date()) {
  return new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
}

function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000);
}

// Pure rule function (unit-tested). Returns { priority, unassigned } or null when no alert applies.
function classify({ days, status, hasAso }) {
  if (status === 'COUNTER_FILED' || days === null || days === undefined) return null;
  const unassigned = !hasAso;
  if (days < 0) return { priority: 'OVERDUE', unassigned };
  if (days <= 1) return { priority: 'CRITICAL', unassigned };
  if (days <= 3) return { priority: 'HIGH', unassigned };
  if (unassigned && days <= UNASSIGNED_HORIZON_DAYS) return { priority: 'UNASSIGNED', unassigned };
  return null;
}

async function listAlerts(user, { priority, department_id, as_of, page = 1, page_size = 25 } = {}) {
  const today = as_of || todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || Number.isNaN(Date.parse(today))) throw new AppError(422, 'as_of must be YYYY-MM-DD');
  const params = [];
  const where = [scopeSql(user, params), "c.status <> 'COUNTER_FILED'"];
  if (department_id) {
    params.push(department_id);
    where.push(`c.department_id = $${params.length}`);
  }
  const r = await query(
    `SELECT c.id, c.case_no, c.case_type, c.status, c.department_id, d.name AS department, c.current_aso_id,
            c.first_hearing_date, c.ca_due_date, c.petitioner_name,
            EXISTS (SELECT 1 FROM legacy_ccms_records l WHERE l.court_case_id = c.id AND l.hearing_date_wrong) AS hearing_date_corrected,
            (c.first_hearing_date < c.marked_govt_at::date) AS hearing_before_marking
       FROM court_cases c LEFT JOIN departments d ON d.id = c.department_id
      WHERE ${where.join(' AND ')}`,
    params,
  );
  let missingHearing = 0;
  const alerts = [];
  for (const c of r.rows) {
    if (!c.first_hearing_date) {
      missingHearing++;
      continue;
    }
    const days = daysBetween(today, c.first_hearing_date);
    const a = classify({ days, status: c.status, hasAso: !!c.current_aso_id });
    if (!a) continue;
    const dataNotes = [];
    if (c.hearing_date_corrected) dataNotes.push('Legacy CCMS stored a different (day/month swapped) hearing date; the High Court date is shown');
    if (c.hearing_before_marking) dataNotes.push('First hearing was before the Registry marked it a government case');
    alerts.push({ ...c, days_remaining: days, priority: a.priority, unassigned: a.unassigned, data_notes: dataNotes });
  }
  const summary = Object.fromEntries(PRIORITY_ORDER.map((p) => [p, alerts.filter((x) => x.priority === p).length]));
  summary.unassigned_flagged = alerts.filter((x) => x.unassigned && x.priority !== 'UNASSIGNED').length;
  summary.missing_hearing_date = missingHearing;
  summary.conflicting_hearing_date = alerts.filter((x) => x.data_notes.length).length;

  let rows = priority ? alerts.filter((x) => x.priority === priority) : alerts;
  // most urgent first: critical, high, unassigned (by date), overdue (most recent first)
  const rank = { CRITICAL: 0, HIGH: 1, UNASSIGNED: 2, OVERDUE: 3 };
  rows = rows.sort((a, b) => rank[a.priority] - rank[b.priority] || (a.priority === 'OVERDUE' ? b.days_remaining - a.days_remaining : a.days_remaining - b.days_remaining));
  return {
    as_of: today, timezone: 'Asia/Kolkata', rules: { unassigned_horizon_days: UNASSIGNED_HORIZON_DAYS },
    summary, page, page_size, total: rows.length,
    items: rows.slice((page - 1) * page_size, page * page_size),
  };
}

module.exports = { listAlerts, classify, todayIst, daysBetween, PRIORITY_ORDER };
