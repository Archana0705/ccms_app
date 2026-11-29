// Imports the case-study pack into PostgreSQL. Safe to run many times (idempotent).
//
//   departments + aliases  <- seeds/*.sql (+ data/ai/departments.csv check)
//   users                  <- data/ccms_users.csv
//   court_cases            <- one row per High Court SR number found in legacy CCMS,
//                             HC fields from hc_middleware_cases.csv (correct dates, full names),
//                             workflow from the earliest-received legacy CCMS row
//   legacy_ccms_records    <- every row of data/ccms_cases.csv, unchanged, incl. duplicates
//   case_assignments       <- every legacy ASO assignment (conflicting ones kept, inactive)
//   case_status_history    <- events from real legacy timestamps only (nothing invented)
//   fetch_checkpoints      <- the old job's last cursor from logs/ccms_fetch.log
//
// HC cases that legacy CCMS never received are NOT inserted here: the ingestion job has to
// recover them (that is the point of the exercise), and reconciliation reports them.

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { pool, withTransaction, bulkInsert } = require('../config/db');
const { readCsv } = require('../utils/csv');
const { istToPg, ddmmyyyyToIso, isoDate } = require('../utils/dates');
const { seed } = require('./migrate');

const DATA = config.paths.data;
const CHECKPOINT_SOURCE = 'hc_middleware';

function pgTs(v, issues, ctx) {
  try {
    return istToPg(v);
  } catch (e) {
    issues.push({ ...ctx, problem: e.message });
    return null;
  }
}

function lastVendorCursor() {
  const log = path.join(config.paths.pack, 'logs', 'ccms_fetch.log');
  if (!fs.existsSync(log)) return null;
  const matches = fs.readFileSync(log, 'utf8').match(/cursor saved last_fetched=(\S+)/g);
  return matches ? matches[matches.length - 1].split('=')[1] : null;
}

async function importHistorical({ quiet = false } = {}) {
  const say = (...a) => !quiet && console.log(...a);
  const issues = []; // invalid / suspicious records, reported - never silently dropped
  const report = { started_at: new Date().toISOString(), counts: {}, corrections: {}, issues };

  await seed({ quiet: true });

  // ---------- read files
  const deptCsv = readCsv(path.join(DATA, 'ai', 'departments.csv'));
  const usersCsv = readCsv(path.join(DATA, 'ccms_users.csv'));
  const hcCsv = readCsv(path.join(DATA, 'hc_middleware_cases.csv'));
  const ccCsv = readCsv(path.join(DATA, 'ccms_cases.csv'));

  await withTransaction(async (client) => {
    // ---------- departments
    await bulkInsert(client, 'departments', ['name'], deptCsv.map((d) => [d.department.trim()]), 'ON CONFLICT (name) DO NOTHING');
    const deptRows = (await client.query('SELECT id, name FROM departments')).rows;
    const deptId = new Map(deptRows.map((d) => [d.name, d.id]));

    // ---------- users
    const userRows = [];
    for (const u of usersCsv) {
      let dId = null;
      if (u.department !== '(all)') {
        dId = deptId.get(u.department) || null;
        if (!dId) {
          issues.push({ file: 'ccms_users.csv', key: u.user_id, problem: `unknown department "${u.department}"` });
          continue;
        }
      }
      userRows.push([u.user_id, u.role, dId, u.designation || null, u.mobile_whatsapp || null]);
    }
    await bulkInsert(client, 'users', ['user_id', 'role', 'department_id', 'designation', 'mobile_whatsapp'], userRows, 'ON CONFLICT (user_id) DO NOTHING');
    const knownUsers = new Set((await client.query('SELECT user_id FROM users')).rows.map((r) => r.user_id));

    // ---------- High Court records (source of truth for case identity and HC fields)
    const hcBySr = new Map();
    const hcByCaseNo = new Map();
    for (const h of hcCsv) {
      const ctx = { file: 'hc_middleware_cases.csv', key: h.sr_no };
      let hearing = null;
      try {
        hearing = ddmmyyyyToIso(h.first_hearing_date);
      } catch (e) {
        issues.push({ ...ctx, problem: e.message });
      }
      const rec = {
        ...h,
        hearing,
        efiled: pgTs(h.efiled_at, issues, ctx),
        sr_at: pgTs(h.registered_sr_at, issues, ctx),
        cnr_at: pgTs(h.cnr_issued_at, issues, ctx),
        marked: pgTs(h.marked_government_case_at, issues, ctx),
        created: pgTs(h.created_at, issues, ctx),
        updated: pgTs(h.updated_at, issues, ctx),
      };
      if (hcBySr.has(h.sr_no)) issues.push({ ...ctx, problem: 'duplicate sr_no in HC file' });
      hcBySr.set(h.sr_no, rec);
      hcByCaseNo.set(h.case_no, rec);
      if (h.case_no.startsWith('SR/')) issues.push({ ...ctx, severity: 'info', problem: 'HC record still has no regular case number' });
      if (hearing && h.marked_government_case_at && hearing < h.marked_government_case_at.slice(0, 10)) {
        issues.push({ ...ctx, severity: 'info', problem: `first hearing ${hearing} is before it was marked a government case (${h.marked_government_case_at})` });
      }
    }

    // ---------- legacy CCMS rows -> resolve to SR number, group duplicates
    const groups = new Map();
    for (const r of ccCsv) {
      const h = hcByCaseNo.get(r.case_no) || hcBySr.get(r.case_no);
      if (!h) {
        issues.push({ file: 'ccms_cases.csv', key: r.case_id, problem: `case_no ${r.case_no} not found in HC data - not imported` });
        continue;
      }
      if (h.cnr !== r.cnr) issues.push({ file: 'ccms_cases.csv', key: r.case_id, severity: 'warning', problem: `CNR ${r.cnr} differs from HC ${h.cnr}` });
      if (r.aso_user_id && !knownUsers.has(r.aso_user_id)) {
        issues.push({ file: 'ccms_cases.csv', key: r.case_id, problem: `unknown ASO ${r.aso_user_id} - assignment kept as unknown` });
        r.aso_user_id = '';
      }
      if (r.routed_department && !deptId.has(r.routed_department)) {
        issues.push({ file: 'ccms_cases.csv', key: r.case_id, problem: `unknown department "${r.routed_department}"` });
        r.routed_department = '';
      }
      if (!groups.has(h.sr_no)) groups.set(h.sr_no, []);
      groups.get(h.sr_no).push(r);
    }
    for (const rows of groups.values()) {
      rows.sort((a, b) => (a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : +a.case_id - +b.case_id));
    }

    // ---------- court_cases (one per SR number)
    const caseCols = ['sr_no', 'cnr', 'case_no', 'previous_case_nos', 'case_type', 'court', 'petitioner_name', 'respondents',
      'efiled_at', 'registered_sr_at', 'cnr_issued_at', 'marked_govt_at', 'hc_created_at', 'hc_updated_at', 'first_hearing_date', 'ca_due_date',
      'received_at', 'received_via', 'status', 'department_id', 'current_aso_id', 'routing_method', 'routing_confidence', 'routing_note',
      'routed_at', 'routed_by', 'admin_actioned_at', 'aso_first_viewed_at', 'rejected_by_section_at', 'reassigned_at', 'sent_for_vetting_at',
      'lo_returned_at', 'vetted_at', 'secretary_approved_at', 'ca_filed_at', 'legacy_record_count', 'has_assignment_conflict'];
    const caseRows = [];
    const statusCount = {};
    for (const [sr, rows] of groups) {
      const h = hcBySr.get(sr);
      const p = rows[0];
      const ctx = { file: 'ccms_cases.csv', key: p.case_id };
      const t = (v) => pgTs(v, issues, ctx);
      const rejectedOpen = p.rejected_by_section_at && !p.reassigned_at;
      let status;
      if (!p.routed_department) status = 'RECEIVED';
      else if (p.ca_filed_at) status = 'COUNTER_FILED';
      else if (!p.aso_user_id || rejectedOpen) status = 'WITH_DEPARTMENT';
      else status = 'WITH_ASO';
      statusCount[status] = (statusCount[status] || 0) + 1;
      const asos = new Set(rows.map((r) => r.aso_user_id).filter(Boolean));
      const oldNos = [...new Set(rows.map((r) => r.case_no).filter((n) => n !== h.case_no))];
      let caDue = null;
      try {
        caDue = isoDate(p.ca_due_date);
      } catch (e) {
        issues.push({ ...ctx, problem: e.message });
      }
      caseRows.push([
        sr, h.cnr, h.case_no, oldNos, h.case_type, h.court, h.petitioner_name, h.respondents,
        h.efiled, h.sr_at, h.cnr_at, h.marked, h.created, h.updated, h.hearing, caDue,
        t(p.received_at), p.received_via === 'MANUAL_SYNC' ? 'LEGACY_MANUAL_SYNC' : 'LEGACY_AUTO_FETCH',
        status, p.routed_department ? deptId.get(p.routed_department) : null,
        status === 'WITH_DEPARTMENT' || status === 'RECEIVED' ? null : p.aso_user_id || null,
        p.routed_by === 'AUTO' ? 'LEGACY_AUTO' : p.routed_by === 'CCMS_CELL' ? 'LEGACY_CELL' : null,
        p.routed_department ? 'HIGH' : null,
        p.routed_department ? `Routed in legacy CCMS by ${p.routed_by}` : null,
        t(p.routed_at), p.routed_by || null, t(p.admin_actioned_at), t(p.aso_first_viewed_at), t(p.rejected_by_section_at),
        t(p.reassigned_at), t(p.sent_for_vetting_at), t(p.lo_returned_at), t(p.vetted_at), t(p.secretary_approved_at), t(p.ca_filed_at),
        rows.length, asos.size > 1,
      ]);
    }
    const newCases = await bulkInsert(client, 'court_cases', caseCols, caseRows, 'ON CONFLICT (sr_no) DO NOTHING');
    const idBySr = new Map((await client.query('SELECT id, sr_no FROM court_cases')).rows.map((r) => [r.sr_no, r.id]));

    // ---------- legacy_ccms_records (every original row)
    const legacyCols = ['legacy_case_id', 'court_case_id', 'is_primary', 'duplicate_cause', 'cnr', 'case_no', 'case_type', 'court',
      'petitioner_name', 'respondents', 'received_at', 'received_via', 'routed_department', 'routed_by', 'routed_at', 'admin_actioned_at',
      'aso_user_id', 'aso_assigned_at', 'aso_first_viewed_at', 'rejected_by_section_at', 'reassigned_at', 'sent_for_vetting_at',
      'lo_returned_at', 'vetted_at', 'secretary_approved_at', 'ca_filed_at', 'first_hearing_date', 'ca_due_date',
      'hearing_date_wrong', 'petitioner_truncated', 'case_no_stale'];
    const legacyRows = [];
    const corr = { hearing_date_wrong: 0, petitioner_truncated: 0, case_no_stale: 0 };
    const dupCause = {};
    for (const [sr, rows] of groups) {
      const h = hcBySr.get(sr);
      let cause = null;
      if (rows.length > 1) {
        const vias = rows.map((r) => r.received_via);
        const hasSr = rows.some((r) => r.case_no.startsWith('SR/'));
        if (hasSr && vias.includes('MANUAL_SYNC')) cause = 'SR-numbered row + regular-numbered row (manual sync matched on case_no)';
        else if (!vias.includes('MANUAL_SYNC')) cause = 'Fetched twice by the auto job (middleware re-send, no unique key)';
        else {
          const firstAuto = rows.find((r) => r.received_via === 'AUTO_FETCH');
          const firstManual = rows.find((r) => r.received_via === 'MANUAL_SYNC');
          cause = firstManual.received_at < firstAuto.received_at
            ? 'Manual sync first, then the auto job inserted it again'
            : 'Auto job and manual sync ran at the same time (race)';
        }
        dupCause[cause] = (dupCause[cause] || 0) + 1;
      }
      rows.forEach((r, i) => {
        const ctx = { file: 'ccms_cases.csv', key: r.case_id };
        const t = (v) => pgTs(v, issues, ctx);
        const wrongDate = !!h.hearing && r.first_hearing_date !== h.hearing;
        const truncated = r.petitioner_name !== h.petitioner_name;
        const stale = r.case_no.startsWith('SR/') && !h.case_no.startsWith('SR/');
        if (wrongDate) corr.hearing_date_wrong++;
        if (truncated) corr.petitioner_truncated++;
        if (stale) corr.case_no_stale++;
        let fhd = null;
        let due = null;
        try {
          fhd = isoDate(r.first_hearing_date);
          due = isoDate(r.ca_due_date);
        } catch (e) {
          issues.push({ ...ctx, problem: e.message });
        }
        legacyRows.push([
          +r.case_id, idBySr.get(sr), i === 0, cause, r.cnr, r.case_no, r.case_type, r.court, r.petitioner_name, r.respondents,
          t(r.received_at), r.received_via, r.routed_department || null, r.routed_by || null, t(r.routed_at), t(r.admin_actioned_at),
          r.aso_user_id || null, t(r.aso_assigned_at), t(r.aso_first_viewed_at), t(r.rejected_by_section_at), t(r.reassigned_at),
          t(r.sent_for_vetting_at), t(r.lo_returned_at), t(r.vetted_at), t(r.secretary_approved_at), t(r.ca_filed_at),
          fhd, due, wrongDate, truncated, stale,
        ]);
      });
    }
    const newLegacy = await bulkInsert(client, 'legacy_ccms_records', legacyCols, legacyRows, 'ON CONFLICT (legacy_case_id) DO NOTHING');

    // ---------- assignments + history from real legacy timestamps
    const asgRows = [];
    const histRows = [];
    for (const [sr, rows] of groups) {
      const caseId = idBySr.get(sr);
      rows.forEach((r, i) => {
        const ctx = { file: 'ccms_cases.csv', key: r.case_id };
        const t = (v) => pgTs(v, issues, ctx);
        const lid = +r.case_id;
        const dId = r.routed_department ? deptId.get(r.routed_department) : null;
        const ev = (event, from, to, at, extra = {}) => {
          if (!at) return;
          histRows.push([caseId, event, from, to, extra.dept || null, extra.aso || null, extra.actor || null, 'LEGACY_IMPORT', extra.note || null, t(at), lid]);
        };

        if (i > 0) {
          // Duplicate legacy row: keep its assignment as history, inactive, so conflicts stay visible.
          ev('LEGACY_DUPLICATE_RECORD', null, null, r.received_at, {
            aso: r.aso_user_id || null, actor: r.received_via,
            note: `Duplicate legacy CCMS record case_id ${r.case_id} (${r.case_no})${r.aso_user_id ? `, assigned to ${r.aso_user_id}` : ''}`,
          });
          if (r.aso_user_id && r.aso_assigned_at) {
            asgRows.push([caseId, r.aso_user_id, 'DEPT_ADMIN (legacy)', t(r.aso_assigned_at), null, 'LEGACY_DUPLICATE_RECORD', false, 'LEGACY', lid,
              `Assignment on duplicate legacy record ${r.case_id}`]);
          }
          return;
        }

        // Primary row -> the case's real history
        ev('RECEIVED', null, 'RECEIVED', r.received_at, { actor: r.received_via, note: `Legacy CCMS case_id ${r.case_id} (${r.case_no})` });
        ev('ROUTED', 'RECEIVED', 'WITH_DEPARTMENT', r.routed_at, { dept: dId, actor: r.routed_by, note: `Routed to ${r.routed_department}` });
        const reassigned = !!r.reassigned_at;
        ev('ASSIGNED', 'WITH_DEPARTMENT', 'WITH_ASO', r.admin_actioned_at, {
          dept: dId, aso: reassigned ? null : r.aso_user_id || null, actor: 'DEPT_ADMIN',
          note: reassigned ? 'First ASO not recorded (legacy CCMS overwrote it on reassignment)' : null,
        });
        ev('ASO_FIRST_LOGIN', 'WITH_ASO', 'WITH_ASO', r.aso_first_viewed_at, { aso: r.aso_user_id || null, note: 'First ASO login after assignment (legacy aso_first_viewed_at)' });
        ev('REJECTED_BY_SECTION', 'WITH_ASO', 'WITH_DEPARTMENT', r.rejected_by_section_at, { dept: dId, note: 'Section said "not our subject"' });
        ev('REASSIGNED', 'WITH_DEPARTMENT', 'WITH_ASO', r.reassigned_at, { dept: dId, aso: r.aso_user_id || null, actor: 'DEPT_ADMIN' });
        ev('SENT_FOR_VETTING', 'WITH_ASO', 'WITH_ASO', r.sent_for_vetting_at, { aso: r.aso_user_id || null });
        ev('LO_RETURNED', 'WITH_ASO', 'WITH_ASO', r.lo_returned_at, {});
        ev('VETTED', 'WITH_ASO', 'WITH_ASO', r.vetted_at, {});
        ev('SECRETARY_APPROVED', 'WITH_ASO', 'WITH_ASO', r.secretary_approved_at, {});
        ev('COUNTER_FILED', 'WITH_ASO', 'COUNTER_FILED', r.ca_filed_at, { aso: r.aso_user_id || null });

        if (r.aso_user_id) {
          const rejectedOpen = r.rejected_by_section_at && !r.reassigned_at;
          if (rejectedOpen) {
            asgRows.push([caseId, r.aso_user_id, 'DEPT_ADMIN (legacy)', t(r.aso_assigned_at), t(r.rejected_by_section_at), 'REJECTED_BY_SECTION', false, 'LEGACY', lid, null]);
          } else if (reassigned) {
            asgRows.push([caseId, r.aso_user_id, 'DEPT_ADMIN (legacy)', t(r.reassigned_at), null, null, true, 'LEGACY', lid,
              'Assigned after a section rejection; the earlier ASO is unknown']);
          } else {
            asgRows.push([caseId, r.aso_user_id, 'DEPT_ADMIN (legacy)', t(r.aso_assigned_at), null, null, true, 'LEGACY', lid, null]);
          }
        }
      });
    }
    const newAsg = await bulkInsert(client, 'case_assignments',
      ['court_case_id', 'aso_user_id', 'assigned_by', 'assigned_at', 'ended_at', 'end_reason', 'is_active', 'source', 'legacy_case_id', 'note'],
      asgRows, 'ON CONFLICT (legacy_case_id) WHERE legacy_case_id IS NOT NULL DO NOTHING');
    const newHist = await bulkInsert(client, 'case_status_history',
      ['court_case_id', 'event', 'from_status', 'to_status', 'department_id', 'aso_user_id', 'actor', 'source', 'note', 'occurred_at', 'legacy_case_id'],
      histRows, 'ON CONFLICT (legacy_case_id, event) WHERE legacy_case_id IS NOT NULL DO NOTHING');

    // ---------- checkpoint: continue from the old job's last cursor (only if none exists yet)
    const cursor = lastVendorCursor();
    if (cursor) {
      await client.query(
        `INSERT INTO fetch_checkpoints (source, last_until) VALUES ($1, $2) ON CONFLICT (source) DO NOTHING`,
        [CHECKPOINT_SOURCE, cursor.replace('T', ' ') + '+05:30'],
      );
    }

    const hcMissing = [...hcBySr.keys()].filter((sr) => !groups.has(sr));
    report.counts = {
      departments: deptRows.length,
      users_in_file: usersCsv.length,
      hc_records_in_file: hcCsv.length,
      legacy_ccms_rows_in_file: ccCsv.length,
      court_cases_from_legacy: groups.size,
      legacy_duplicate_groups: [...groups.values()].filter((g) => g.length > 1).length,
      legacy_duplicate_extra_rows: [...groups.values()].reduce((s, g) => s + g.length - 1, 0),
      legacy_assignment_conflicts: [...groups.values()].filter((g) => new Set(g.map((r) => r.aso_user_id).filter(Boolean)).size > 1).length,
      hc_records_never_received_by_legacy_ccms: hcMissing.length,
      status_after_import: statusCount,
      inserted_this_run: { court_cases: newCases, legacy_ccms_records: newLegacy, case_assignments: newAsg, case_status_history: newHist },
      checkpoint_start: cursor,
    };
    report.corrections = {
      ...corr,
      note: 'court_cases uses the HC values (strict dd/mm/yyyy hearing date, full petitioner name, current case number); the legacy values stay in legacy_ccms_records with these flags.',
    };
    report.legacy_duplicate_causes = dupCause;
    report.hc_records_never_received = hcMissing.map((sr) => ({ sr_no: sr, case_no: hcBySr.get(sr).case_no, marked: hcBySr.get(sr).marked_government_case_at }));
  });

  report.finished_at = new Date().toISOString();
  report.issue_summary = issues.reduce((acc, i) => ((acc[i.problem.replace(/[0-9:\-\/ ]{6,}.*/, '…')] = (acc[i.problem.replace(/[0-9:\-\/ ]{6,}.*/, '…')] || 0) + 1), acc), {});
  if (!quiet) {
    fs.writeFileSync(path.join(__dirname, 'import_report.json'), JSON.stringify(report, null, 2));
    say(JSON.stringify(report.counts, null, 2));
    say('corrections:', JSON.stringify(report.corrections));
    say('issues:', issues.length, JSON.stringify(report.issue_summary));
    say('Full report: backend/database/import_report.json');
  }
  return report;
}

module.exports = { importHistorical, CHECKPOINT_SOURCE };

if (require.main === module) {
  importHistorical()
    .then(() => pool.end())
    .catch((err) => {
      console.error('import failed:', err.message);
      process.exit(1);
    });
}
