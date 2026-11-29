// Case queries and workflow: RECEIVED -> WITH_DEPARTMENT -> WITH_ASO -> COUNTER_FILED.
// Every change is written to case_status_history; assignments are never overwritten, only ended.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { query, withTransaction } = require('../config/db');
const { AppError } = require('../utils/errors');

const STATUSES = ['RECEIVED', 'WITH_DEPARTMENT', 'WITH_ASO', 'COUNTER_FILED'];

// ----------------------------------------------------------------------------- access scope
// CCMS cell and Deputy Secretary see everything (the Deputy Secretary is read-only);
// a nodal officer sees their department; an ASO sees cases assigned to them.
const SEES_ALL = ['CCMS_CELL', 'DEPUTY_SECRETARY'];
function scopeSql(user, params) {
  if (SEES_ALL.includes(user.role)) return 'TRUE';
  if (user.role === 'DEPT_ADMIN') {
    params.push(user.dept);
    return `c.department_id = $${params.length}`;
  }
  params.push(user.sub);
  return `c.current_aso_id = $${params.length}`;
}

function canSee(user, c) {
  if (SEES_ALL.includes(user.role)) return true;
  if (user.role === 'DEPT_ADMIN') return c.department_id === user.dept;
  return c.current_aso_id === user.sub;
}

const CASE_COLUMNS = `
  c.id, c.sr_no, c.cnr, c.case_no, c.previous_case_nos, c.case_type, c.court, c.petitioner_name, c.respondents,
  c.efiled_at, c.first_hearing_date, c.ca_due_date, c.status, c.department_id, d.name AS department, c.current_aso_id,
  (SELECT u.designation FROM users u WHERE u.user_id = c.current_aso_id) AS aso_designation,
  c.routing_method, c.routing_confidence, c.routing_note, c.received_at, c.received_via,
  c.legacy_record_count, c.has_assignment_conflict,
  (c.first_hearing_date - (now() AT TIME ZONE 'Asia/Kolkata')::date) AS days_to_hearing`;

// ----------------------------------------------------------------------------- list / detail
async function listCases(user, f) {
  const params = [];
  const where = [scopeSql(user, params)];
  if (f.search) {
    params.push(`%${f.search}%`);
    const p = `$${params.length}`;
    where.push(`(c.case_no ILIKE ${p} OR c.sr_no ILIKE ${p} OR c.cnr ILIKE ${p} OR c.petitioner_name ILIKE ${p}
                 OR c.respondents ILIKE ${p} OR array_to_string(c.previous_case_nos, ' ') ILIKE ${p})`);
  }
  if (f.status) {
    params.push(f.status);
    where.push(`c.status = $${params.length}`);
  }
  if (f.department_id) {
    params.push(f.department_id);
    where.push(`c.department_id = $${params.length}`);
  }
  if (f.queue === 'manual_review') where.push(`c.status = 'RECEIVED'`);
  if (f.queue === 'rejected') where.push(`c.status = 'WITH_DEPARTMENT' AND c.rejected_by_section_at IS NOT NULL AND (c.reassigned_at IS NULL OR c.reassigned_at < c.rejected_by_section_at)`);
  if (f.queue === 'unassigned') where.push(`c.status = 'WITH_DEPARTMENT'`);
  if (f.queue === 'conflicts') where.push('c.has_assignment_conflict');
  // auto-routed with MEDIUM confidence (typo match / non-State R-1) and not yet with an ASO -> worth a human check
  if (f.queue === 'low_confidence') where.push("c.status = 'WITH_DEPARTMENT' AND c.routing_confidence = 'MEDIUM' AND c.current_aso_id IS NULL");
  if (f.hearing_within_days !== undefined) {
    params.push(f.hearing_within_days);
    where.push(`c.status <> 'COUNTER_FILED' AND c.first_hearing_date BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date
                AND (now() AT TIME ZONE 'Asia/Kolkata')::date + $${params.length}::int`);
  }
  const whereSql = where.join(' AND ');
  const order = f.sort === 'hearing' ? 'c.first_hearing_date ASC NULLS LAST, c.id' : 'c.received_at DESC, c.id DESC';

  const total = (await query(`SELECT count(*)::int AS n FROM court_cases c WHERE ${whereSql}`, params)).rows[0].n;
  params.push(f.page_size, (f.page - 1) * f.page_size);
  const rows = await query(
    `SELECT ${CASE_COLUMNS} FROM court_cases c LEFT JOIN departments d ON d.id = c.department_id
      WHERE ${whereSql} ORDER BY ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { page: f.page, page_size: f.page_size, total, items: rows.rows };
}

async function loadCase(id, client = { query }) {
  const r = await client.query(
    `SELECT c.*, d.name AS department FROM court_cases c LEFT JOIN departments d ON d.id = c.department_id WHERE c.id = $1`,
    [id],
  );
  if (!r.rowCount) throw new AppError(404, 'Case not found');
  return r.rows[0];
}

async function getCase(user, id) {
  const c = await loadCase(id);
  if (!canSee(user, c)) throw new AppError(403, 'You do not have access to this case');
  const assignments = await query(
    `SELECT a.id, a.aso_user_id, u.designation, a.assigned_by, a.assigned_at, a.ended_at, a.end_reason, a.is_active, a.source, a.legacy_case_id, a.note
       FROM case_assignments a JOIN users u ON u.user_id = a.aso_user_id
      WHERE a.court_case_id = $1 ORDER BY a.assigned_at, a.id`,
    [id],
  );
  const legacy = await query(
    `SELECT legacy_case_id, is_primary, duplicate_cause, case_no, received_at, received_via, routed_department, aso_user_id,
            first_hearing_date, hearing_date_wrong, petitioner_name, petitioner_truncated, case_no_stale
       FROM legacy_ccms_records WHERE court_case_id = $1 ORDER BY received_at, legacy_case_id`,
    [id],
  );
  return { ...c, assignments: assignments.rows, legacy_records: legacy.rows, historical_analysis: phase1Analysis(c.case_no) };
}

// Phase 1 evidence timeline (analysis/senthil_case_timeline.json), attached read-only to the case it describes.
// It describes what happened in the OLD system; the frontend shows it separately from the current status.
function phase1Analysis(caseNo) {
  try {
    const file = path.join(config.paths.root, 'analysis', 'senthil_case_timeline.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.facts && data.facts.case_no === caseNo) {
      return { source: 'analysis/senthil_case_timeline.json', timeline: data.timeline, failures: data.failures_in_order, unknowns: data.unknowns };
    }
  } catch { /* analysis file not present - nothing to attach */ }
  return null;
}

// The assigned ASO actually opened the case page. Recorded once per assignment as a real event
// (legacy aso_first_viewed_at was only the ASO's next login, not proof the case was seen).
async function markOpened(user, id) {
  if (user.role !== 'SECTION_ASO') return { recorded: false };
  return withTransaction(async (client) => {
    await client.query('SELECT 1 FROM court_cases WHERE id = $1 FOR UPDATE', [id]);
    const c = await loadCase(id, client);
    if (c.current_aso_id !== user.sub) return { recorded: false };
    const asg = await client.query(
      'SELECT assigned_at FROM case_assignments WHERE court_case_id = $1 AND is_active AND aso_user_id = $2', [id, user.sub]);
    const since = asg.rowCount ? asg.rows[0].assigned_at : null;
    const seen = await client.query(
      `SELECT 1 FROM case_status_history WHERE court_case_id = $1 AND event = 'OPENED_BY_ASO' AND aso_user_id = $2
          AND ($3::timestamptz IS NULL OR occurred_at >= $3)`, [id, user.sub, since]);
    if (seen.rowCount) return { recorded: false };
    await client.query(
      `INSERT INTO case_status_history (court_case_id, event, from_status, to_status, department_id, aso_user_id, actor, source, note, occurred_at)
       VALUES ($1, 'OPENED_BY_ASO', $2, $2, $3, $4, $4, 'USER', 'Assigned ASO opened the case', now())`,
      [id, c.status, c.department_id, user.sub]);
    await client.query('UPDATE court_cases SET aso_first_viewed_at = COALESCE(aso_first_viewed_at, now()) WHERE id = $1', [id]);
    return { recorded: true };
  });
}

async function getHistory(user, id) {
  const c = await loadCase(id);
  if (!canSee(user, c)) throw new AppError(403, 'You do not have access to this case');
  const h = await query(
    `SELECT h.id, h.event, h.from_status, h.to_status, d.name AS department, h.aso_user_id, h.actor, h.source, h.note,
            h.occurred_at, h.legacy_case_id
       FROM case_status_history h LEFT JOIN departments d ON d.id = h.department_id
      WHERE h.court_case_id = $1 ORDER BY h.occurred_at, h.id`,
    [id],
  );
  return { case_id: c.id, case_no: c.case_no, sr_no: c.sr_no, status: c.status, history: h.rows };
}

async function addHistory(client, caseId, ev) {
  await client.query(
    `INSERT INTO case_status_history (court_case_id, event, from_status, to_status, department_id, aso_user_id, actor, source, note, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'USER', $8, now())`,
    [caseId, ev.event, ev.from, ev.to, ev.department_id || null, ev.aso_user_id || null, ev.actor, ev.note || null],
  );
}

// ----------------------------------------------------------------------------- workflow actions
// CCMS cell routes a case (from the manual review queue, or re-routes before an ASO has it).
async function routeCase(user, id, { department_id, note }) {
  if (user.role !== 'CCMS_CELL') throw new AppError(403, 'Only the CCMS cell can route cases');
  return withTransaction(async (client) => {
    await client.query('SELECT 1 FROM court_cases WHERE id = $1 FOR UPDATE', [id]);
    const c = await loadCase(id, client);
    if (!['RECEIVED', 'WITH_DEPARTMENT'].includes(c.status)) {
      throw new AppError(409, `Cannot route a case that is ${c.status}. The department must take it back from the ASO first.`);
    }
    const dept = await client.query('SELECT id, name FROM departments WHERE id = $1', [department_id]);
    if (!dept.rowCount) throw new AppError(422, 'Unknown department_id');
    if (c.department_id === department_id) throw new AppError(409, `Case is already with ${dept.rows[0].name}`);
    await client.query(
      `UPDATE court_cases SET status = 'WITH_DEPARTMENT', department_id = $2, routing_method = 'MANUAL', routing_confidence = 'HIGH',
              routing_note = $3, routed_at = now(), routed_by = $4, routing_attempted_at = COALESCE(routing_attempted_at, now()), updated_at = now()
        WHERE id = $1`,
      [id, department_id, note || 'Routed by CCMS cell', user.sub],
    );
    await addHistory(client, id, {
      event: c.status === 'RECEIVED' ? 'ROUTED' : 'REROUTED', from: c.status, to: 'WITH_DEPARTMENT', department_id,
      actor: user.sub, note: note || `Routed to ${dept.rows[0].name}`,
    });
    return loadCase(id, client);
  });
}

// Nodal officer (or CCMS cell) assigns / reassigns an ASO of the case's department.
async function assignCase(user, id, { aso_user_id, note }) {
  if (!['DEPT_ADMIN', 'CCMS_CELL'].includes(user.role)) throw new AppError(403, 'Only the nodal officer or CCMS cell can assign an ASO');
  return withTransaction(async (client) => {
    await client.query('SELECT 1 FROM court_cases WHERE id = $1 FOR UPDATE', [id]);
    const c = await loadCase(id, client);
    if (user.role === 'DEPT_ADMIN' && c.department_id !== user.dept) throw new AppError(403, 'This case is not with your department');
    if (!['WITH_DEPARTMENT', 'WITH_ASO'].includes(c.status)) throw new AppError(409, `Cannot assign an ASO when the case is ${c.status}`);
    const aso = await client.query(`SELECT user_id, role, department_id, is_active FROM users WHERE user_id = $1`, [aso_user_id]);
    if (!aso.rowCount || aso.rows[0].role !== 'SECTION_ASO' || !aso.rows[0].is_active) throw new AppError(422, 'aso_user_id must be an active section ASO');
    if (aso.rows[0].department_id !== c.department_id) throw new AppError(422, "The ASO must belong to the case's department");
    if (c.current_aso_id === aso_user_id) throw new AppError(409, `Case is already assigned to ${aso_user_id}`);

    const prev = await client.query(
      `UPDATE case_assignments SET is_active = false, ended_at = now(), end_reason = 'REASSIGNED'
        WHERE court_case_id = $1 AND is_active RETURNING aso_user_id`,
      [id],
    );
    await client.query(
      `INSERT INTO case_assignments (court_case_id, aso_user_id, assigned_by, assigned_at, is_active, source, note)
       VALUES ($1, $2, $3, now(), true, 'APP', $4)`,
      [id, aso_user_id, user.sub, note || null],
    );
    const isReassign = prev.rowCount > 0 || !!c.rejected_by_section_at || !!c.admin_actioned_at;
    await client.query(
      `UPDATE court_cases SET status = 'WITH_ASO', current_aso_id = $2, admin_actioned_at = COALESCE(admin_actioned_at, now()),
              reassigned_at = CASE WHEN $3 THEN now() ELSE reassigned_at END, updated_at = now()
        WHERE id = $1`,
      [id, aso_user_id, isReassign],
    );
    await addHistory(client, id, {
      event: isReassign ? 'REASSIGNED' : 'ASSIGNED', from: c.status, to: 'WITH_ASO', department_id: c.department_id,
      aso_user_id, actor: user.sub,
      note: [prev.rowCount ? `Previously with ${prev.rows.map((r) => r.aso_user_id).join(', ')}` : null, note].filter(Boolean).join('. ') || null,
    });
    return loadCase(id, client);
  });
}

// Allowed status changes through PATCH /status. Routing and assignment have their own endpoints.
const TRANSITIONS = {
  'WITH_ASO->COUNTER_FILED': { event: 'COUNTER_FILED', roles: ['SECTION_ASO', 'DEPT_ADMIN', 'CCMS_CELL'] },
  'WITH_ASO->WITH_DEPARTMENT': { event: 'REJECTED_BY_SECTION', roles: ['SECTION_ASO', 'DEPT_ADMIN'], noteRequired: true },
  'WITH_DEPARTMENT->RECEIVED': { event: 'RETURNED_TO_CELL', roles: ['DEPT_ADMIN', 'CCMS_CELL'], noteRequired: true },
};

async function updateStatus(user, id, { status, note }) {
  return withTransaction(async (client) => {
    await client.query('SELECT 1 FROM court_cases WHERE id = $1 FOR UPDATE', [id]);
    const c = await loadCase(id, client);
    if (!canSee(user, c)) throw new AppError(403, 'You do not have access to this case');
    const key = `${c.status}->${status}`;
    if (key === 'RECEIVED->WITH_DEPARTMENT') throw new AppError(422, 'Use PATCH /api/cases/:id/route to send a case to a department');
    if (key === 'WITH_DEPARTMENT->WITH_ASO') throw new AppError(422, 'Use PATCH /api/cases/:id/assign to assign an ASO');
    const t = TRANSITIONS[key];
    if (!t) throw new AppError(422, `Status change ${c.status} -> ${status} is not allowed`, { allowed_from_current: Object.keys(TRANSITIONS).filter((k) => k.startsWith(c.status + '->')).map((k) => k.split('->')[1]) });
    if (!t.roles.includes(user.role)) throw new AppError(403, `Your role cannot change ${c.status} -> ${status}`);
    if (user.role === 'SECTION_ASO' && c.current_aso_id !== user.sub) throw new AppError(403, 'Only the assigned ASO can do this');
    if (user.role === 'DEPT_ADMIN' && c.department_id !== user.dept) throw new AppError(403, 'This case is not with your department');
    if (t.noteRequired && !note) throw new AppError(422, 'A note (reason) is required for this change');

    if (key === 'WITH_ASO->COUNTER_FILED') {
      await client.query(`UPDATE court_cases SET status = 'COUNTER_FILED', ca_filed_at = now(), updated_at = now() WHERE id = $1`, [id]);
    } else if (key === 'WITH_ASO->WITH_DEPARTMENT') {
      await client.query(
        `UPDATE case_assignments SET is_active = false, ended_at = now(), end_reason = 'REJECTED_BY_SECTION' WHERE court_case_id = $1 AND is_active`,
        [id],
      );
      await client.query(
        `UPDATE court_cases SET status = 'WITH_DEPARTMENT', current_aso_id = NULL, rejected_by_section_at = now(), updated_at = now() WHERE id = $1`,
        [id],
      );
    } else if (key === 'WITH_DEPARTMENT->RECEIVED') {
      await client.query(
        `UPDATE court_cases SET status = 'RECEIVED', department_id = NULL, routing_method = 'NONE', routing_confidence = 'NONE',
                routing_note = $2, routing_attempted_at = now(), updated_at = now() WHERE id = $1`,
        [id, `Returned to CCMS cell by ${user.sub}: ${note}`],
      );
    }
    await addHistory(client, id, {
      event: t.event, from: c.status, to: status, department_id: c.department_id, aso_user_id: c.current_aso_id,
      actor: user.sub, note,
    });
    return loadCase(id, client);
  });
}

module.exports = { listCases, getCase, getHistory, routeCase, assignCase, updateStatus, markOpened, phase1Analysis, scopeSql, STATUSES, TRANSITIONS };
