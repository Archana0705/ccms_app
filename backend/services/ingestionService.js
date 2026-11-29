// Reliable case ingestion from the High Court middleware.
//
// How each Phase 1 bug is addressed:
//  * Cursor saved BEFORE the fetch, failures never retried (482 cases lost)
//      -> retries with backoff; the checkpoint is written in the SAME transaction as the records,
//         only after every record is stored. A failed run leaves the checkpoint untouched.
//  * Watermark on marked_government_case_at, which is back-dated vs. availability (154 cases invisible)
//      -> every run re-reads an overlapping look-back window (default 24 h) and also asks
//         by=updated, so late-arriving and renumbered records are picked up.
//  * Plain INSERT, no unique key (341 duplicate groups)
//      -> UNIQUE(sr_no) + "select, then insert or update" in one transaction; re-sends are no-ops.
//  * Updates never applied (209 stale SR numbers)
//      -> HC-owned fields are updated when they change; old case numbers kept in previous_case_nos.
//  * Manual sync + auto job running concurrently (race)
//      -> PostgreSQL advisory lock; an overlapping run is recorded as SKIPPED.
//  * dd/mm/yyyy parsed as mm/dd (1,140 dates), names cut at 30 bytes (1,593)
//      -> strict dd/mm/yyyy parser; names stored in full.
//  * Only a monthly manual sync as safety net -> nightly reconciliation that recovers missing cases.
//
// Re-ingesting a case NEVER touches workflow columns (status, department, ASO, timestamps).

const config = require('../config');
const { pool } = require('../config/db');
const { istToPg, ddmmyyyyToIso, parseIst, formatIstMinute, formatIstPg, floorToMinute } = require('../utils/dates');
const { getRouter } = require('./routingService');
const { createDefaultSource } = require('./hcSource');

const CHECKPOINT_SOURCE = 'hc_middleware';
const LOCK_KEY = 820417; // any constant; identifies "the ingestion job" for pg_try_advisory_lock

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safeTs(v) {
  try {
    return istToPg(v);
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------- routing helpers
async function applyRouting(client, caseId, result, { at, actor = 'ROUTER' }) {
  if (result.routed) {
    const res = await client.query(
      `UPDATE court_cases SET status = 'WITH_DEPARTMENT', department_id = $2, routing_method = $3, routing_confidence = $4,
              routing_note = $5, routed_at = $6, routed_by = $7, routing_attempted_at = $6, updated_at = now()
        WHERE id = $1 AND status = 'RECEIVED'`,
      [caseId, result.departmentId, result.method, result.confidence, [result.matched, result.reason].filter(Boolean).join(' - '), at, actor],
    );
    if (res.rowCount) {
      await client.query(
        `INSERT INTO case_status_history (court_case_id, event, from_status, to_status, department_id, actor, source, note, occurred_at)
         VALUES ($1, 'ROUTED', 'RECEIVED', 'WITH_DEPARTMENT', $2, $3, 'ROUTER', $4, $5)`,
        [caseId, result.departmentId, actor, `${result.method} (${result.confidence}) ${result.matched}`, at],
      );
    }
    return res.rowCount > 0;
  }
  await client.query(
    `UPDATE court_cases SET routing_method = 'NONE', routing_confidence = 'NONE', routing_note = $2, routing_attempted_at = $3, updated_at = now()
      WHERE id = $1 AND status = 'RECEIVED'`,
    [caseId, result.reason, at],
  );
  await client.query(
    `INSERT INTO case_status_history (court_case_id, event, from_status, to_status, actor, source, note, occurred_at)
     VALUES ($1, 'ROUTING_UNMATCHED', 'RECEIVED', 'RECEIVED', $2, 'ROUTER', $3, $4)`,
    [caseId, actor, `Sent to manual review queue: ${result.reason}`, at],
  );
  return false;
}

// Route every RECEIVED case the new router has not tried yet (e.g. legacy "Not Decided" cases).
async function routePendingCases(client, at) {
  const router = await getRouter();
  const pending = await client.query(
    `SELECT id, respondents FROM court_cases WHERE status = 'RECEIVED' AND routing_attempted_at IS NULL ORDER BY id FOR UPDATE`,
  );
  let routed = 0;
  let unrouted = 0;
  for (const c of pending.rows) {
    const ok = await applyRouting(client, c.id, router.route(c.respondents), { at });
    if (ok) routed++;
    else unrouted++;
  }
  return { routed, unrouted };
}

// ----------------------------------------------------------------------------- upsert one HC record
// Returns 'inserted' | 'updated' | 'unchanged'.
async function upsertCase(client, rec, { via, at, router }) {
  for (const f of ['sr_no', 'cnr', 'case_no', 'case_type', 'court']) {
    if (!rec[f]) throw new Error(`record without ${f}: ${JSON.stringify(rec).slice(0, 200)}`);
  }
  let hearing = null;
  let hearingNote = null;
  try {
    hearing = ddmmyyyyToIso(rec.first_hearing_date);
  } catch (e) {
    hearingNote = `Invalid first_hearing_date from HC: ${e.message}`;
  }
  const hc = {
    cnr: rec.cnr, case_no: rec.case_no, case_type: rec.case_type, court: rec.court,
    petitioner_name: rec.petitioner_name || null, respondents: rec.respondents || null,
    first_hearing_date: hearing, hc_updated_at: safeTs(rec.updated_at),
  };

  const existing = await client.query(
    `SELECT id, cnr, case_no, case_type, court, petitioner_name, respondents, first_hearing_date, hc_updated_at
       FROM court_cases WHERE sr_no = $1 FOR UPDATE`,
    [rec.sr_no],
  );

  if (!existing.rowCount) {
    const route = router.route(rec.respondents);
    const routed = route.routed;
    const ins = await client.query(
      `INSERT INTO court_cases (sr_no, cnr, case_no, case_type, court, petitioner_name, respondents,
              efiled_at, registered_sr_at, cnr_issued_at, marked_govt_at, hc_created_at, hc_updated_at, first_hearing_date,
              received_at, received_via, status, department_id, routing_method, routing_confidence, routing_note,
              routing_attempted_at, routed_at, routed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$15,$22,$23)
       ON CONFLICT (sr_no) DO NOTHING RETURNING id`,
      [rec.sr_no, hc.cnr, hc.case_no, hc.case_type, hc.court, hc.petitioner_name, hc.respondents,
        safeTs(rec.efiled_at), safeTs(rec.registered_sr_at), safeTs(rec.cnr_issued_at), safeTs(rec.marked_government_case_at),
        safeTs(rec.created_at), hc.hc_updated_at, hc.first_hearing_date,
        at, via, routed ? 'WITH_DEPARTMENT' : 'RECEIVED', routed ? route.departmentId : null,
        route.method, route.confidence, [route.matched, route.reason].filter(Boolean).join(' - ') || null,
        routed ? at : null, routed ? 'ROUTER' : null],
    );
    if (!ins.rowCount) return { result: 'unchanged' }; // inserted concurrently by someone else - nothing to do
    const id = ins.rows[0].id;
    const src = via === 'RECONCILIATION' ? 'RECONCILIATION' : 'INGESTION';
    await client.query(
      `INSERT INTO case_status_history (court_case_id, event, from_status, to_status, actor, source, note, occurred_at)
       VALUES ($1, 'RECEIVED', NULL, 'RECEIVED', $2, $3, $4, $5)`,
      [id, via, src, [`Fetched from HC middleware as ${hc.case_no}`, hearingNote].filter(Boolean).join('. '), at],
    );
    await client.query(
      `INSERT INTO case_status_history (court_case_id, event, from_status, to_status, department_id, actor, source, note, occurred_at)
       VALUES ($1, $2, 'RECEIVED', $3, $4, 'ROUTER', 'ROUTER', $5, $6)`,
      [id, routed ? 'ROUTED' : 'ROUTING_UNMATCHED', routed ? 'WITH_DEPARTMENT' : 'RECEIVED', routed ? route.departmentId : null,
        routed ? `${route.method} (${route.confidence}) ${route.matched}` : `Sent to manual review queue: ${route.reason}`, at],
    );
    return { result: 'inserted', routed };
  }

  // Existing case: update High Court fields only if something changed. Workflow is never touched.
  const old = existing.rows[0];
  const changed = Object.keys(hc).filter((k) => hc[k] !== null && String(old[k] ?? '') !== String(hc[k]));
  if (!changed.length) return { result: 'unchanged' };

  await client.query(
    `UPDATE court_cases SET
        cnr = $2, case_no = $3, case_type = $4, court = $5,
        petitioner_name = COALESCE($6, petitioner_name), respondents = COALESCE($7, respondents),
        first_hearing_date = COALESCE($8, first_hearing_date), hc_updated_at = COALESCE($9, hc_updated_at),
        previous_case_nos = CASE WHEN case_no <> $3 AND NOT (case_no = ANY(previous_case_nos))
                                 THEN array_append(previous_case_nos, case_no) ELSE previous_case_nos END,
        updated_at = now()
      WHERE id = $1`,
    [old.id, hc.cnr, hc.case_no, hc.case_type, hc.court, hc.petitioner_name, hc.respondents, hc.first_hearing_date, hc.hc_updated_at],
  );
  const note = changed.includes('case_no')
    ? `Case number changed ${old.case_no} -> ${hc.case_no}; fields: ${changed.join(', ')}`
    : `HC fields changed: ${changed.join(', ')}`;
  await client.query(
    `INSERT INTO case_status_history (court_case_id, event, actor, source, note, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [old.id, changed.includes('case_no') ? 'CASE_NO_CHANGED' : 'HC_UPDATED', via, via === 'RECONCILIATION' ? 'RECONCILIATION' : 'INGESTION', note, at],
  );
  return { result: 'updated' };
}

// ----------------------------------------------------------------------------- fetching with retries
async function fetchWithRetry(source, windows, { maxAttempts, retryDelayMs }) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const merged = new Map(); // dedupe re-sends and the overlap between the two queries
      let raw = 0;
      for (const w of windows) {
        const recs = await source.fetchCases(w);
        raw += recs.length;
        for (const r of recs) merged.set(r.sr_no, r);
      }
      return { records: [...merged.values()], raw, attempts: attempt };
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) await sleep(retryDelayMs * 2 ** (attempt - 1));
    }
  }
  const e = new Error(lastError ? lastError.message : 'fetch failed');
  e.attempts = maxAttempts;
  throw e;
}

async function readCheckpoint(client) {
  const r = await client.query(
    `SELECT to_char(last_until AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI') AS last_until FROM fetch_checkpoints WHERE source = $1`,
    [CHECKPOINT_SOURCE],
  );
  return r.rowCount ? r.rows[0].last_until : null;
}

// ----------------------------------------------------------------------------- one ingestion run
// mode 'incremental': window = (checkpoint - lookback, now], advances the checkpoint on success.
// mode 'full'       : window = (initialSince, now], used by reconciliation; checkpoint untouched.
async function runIngestion(opts = {}) {
  const ing = config.ingestion;
  const {
    trigger = 'MANUAL',
    mode = 'incremental',
    now = new Date(),
    source = createDefaultSource(),
    maxAttempts = ing.maxAttempts,
    retryDelayMs = ing.retryDelayMs,
    lookbackHours = ing.lookbackHours,
  } = opts;

  const client = await pool.connect();
  let locked = false;
  let runId = null;
  try {
    locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
    if (!locked) {
      const r = await client.query(
        `INSERT INTO fetch_runs (trigger, source, status, finished_at, error_message)
         VALUES ($1, $2, 'SKIPPED', now(), 'Another ingestion run is in progress') RETURNING id`,
        [trigger, source.name],
      );
      return { runId: r.rows[0].id, status: 'SKIPPED', reason: 'Another ingestion run is in progress' };
    }

    const untilDate = floorToMinute(now);
    const until = formatIstMinute(untilDate);
    const at = formatIstPg(now);
    let since;
    if (mode === 'full') {
      since = ing.initialSince;
    } else {
      const cp = await readCheckpoint(client);
      const base = cp ? parseIst(cp) : parseIst(ing.initialSince);
      const withLookback = new Date(base.getTime() - lookbackHours * 3600 * 1000);
      since = formatIstMinute(new Date(Math.max(withLookback.getTime(), parseIst(ing.initialSince).getTime())));
    }

    runId = (await client.query(
      `INSERT INTO fetch_runs (trigger, source, window_since, window_until, status, started_at)
       VALUES ($1, $2, $3, $4, 'RUNNING', $5) RETURNING id`,
      [trigger, source.name, since.replace('T', ' ') + '+05:30', until.replace('T', ' ') + '+05:30', at],
    )).rows[0].id;

    // 1) fetch (with retries). Both selections: by mark time and by update time.
    let fetched;
    try {
      fetched = await fetchWithRetry(source, [{ since, until, by: 'marked' }, { since, until, by: 'updated' }], { maxAttempts, retryDelayMs });
    } catch (err) {
      await client.query(
        `UPDATE fetch_runs SET status = 'FAILED', attempts = $2, finished_at = now(), error_message = $3 WHERE id = $1`,
        [runId, err.attempts || maxAttempts, err.message],
      );
      return { runId, status: 'FAILED', attempts: err.attempts || maxAttempts, error: err.message, window: { since, until } };
    }

    // 2) store everything + advance checkpoint in ONE transaction
    const router = await getRouter();
    const counts = { inserted: 0, updated: 0, unchanged: 0, routed: 0, unrouted: 0 };
    const via = mode === 'full' ? 'RECONCILIATION' : 'AUTO_FETCH';
    const recovered = [];
    try {
      await client.query('BEGIN');
      for (const rec of fetched.records) {
        const r = await upsertCase(client, rec, { via, at, router });
        counts[r.result]++;
        if (r.result === 'inserted') {
          if (r.routed) counts.routed++;
          else counts.unrouted++;
          recovered.push(rec.case_no);
        }
      }
      const pending = await routePendingCases(client, at);
      counts.routed += pending.routed;
      counts.unrouted += pending.unrouted;
      if (mode === 'incremental') {
        await client.query(
          `INSERT INTO fetch_checkpoints (source, last_until, last_run_id, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (source) DO UPDATE SET last_until = GREATEST(fetch_checkpoints.last_until, EXCLUDED.last_until),
                                              last_run_id = EXCLUDED.last_run_id, updated_at = now()`,
          [CHECKPOINT_SOURCE, until.replace('T', ' ') + '+05:30', runId],
        );
      }
      await client.query(
        `UPDATE fetch_runs SET status = 'SUCCESS', attempts = $2, fetched = $3, inserted = $4, updated = $5, unchanged = $6,
                routed = $7, unrouted = $8, raw_records = $9, finished_at = now() WHERE id = $1`,
        [runId, fetched.attempts, fetched.records.length, counts.inserted, counts.updated, counts.unchanged, counts.routed, counts.unrouted, fetched.raw],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      await client.query(
        `UPDATE fetch_runs SET status = 'FAILED', attempts = $2, finished_at = now(), error_message = $3 WHERE id = $1`,
        [runId, fetched.attempts, `Processing failed, nothing stored, checkpoint unchanged: ${err.message}`],
      );
      return { runId, status: 'FAILED', error: err.message, window: { since, until } };
    }

    return {
      runId, status: 'SUCCESS', mode, window: { since, until }, attempts: fetched.attempts,
      fetched: fetched.records.length, raw_records: fetched.raw, ...counts, new_case_nos: recovered.slice(0, 50),
    };
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
  }
}

// ----------------------------------------------------------------------------- reconciliation
// Read-only comparison of everything the middleware holds with what CCMS holds.
async function reconciliationReport({ source = createDefaultSource(), now = new Date(), maxAttempts, retryDelayMs } = {}) {
  const ing = config.ingestion;
  const until = formatIstMinute(floorToMinute(now));
  const { records } = await fetchWithRetry(source, [{ since: ing.initialSince, until, by: 'marked' }], {
    maxAttempts: maxAttempts || ing.maxAttempts, retryDelayMs: retryDelayMs ?? ing.retryDelayMs,
  });
  const hc = new Map(records.map((r) => [r.sr_no, r]));
  const db = await pool.query('SELECT id, sr_no, case_no, first_hearing_date, status FROM court_cases');
  const ccms = new Map(db.rows.map((r) => [r.sr_no, r]));

  const missing = [];
  const caseNoMismatch = [];
  const hearingMismatch = [];
  for (const [sr, r] of hc) {
    const c = ccms.get(sr);
    if (!c) {
      missing.push({ sr_no: sr, case_no: r.case_no, cnr: r.cnr, marked_government_case_at: r.marked_government_case_at, first_hearing_date: r.first_hearing_date });
      continue;
    }
    if (c.case_no !== r.case_no) caseNoMismatch.push({ id: c.id, sr_no: sr, ccms: c.case_no, hc: r.case_no });
    let h = null;
    try {
      h = ddmmyyyyToIso(r.first_hearing_date);
    } catch { /* reported as mismatch below */ }
    if (h !== c.first_hearing_date) hearingMismatch.push({ id: c.id, sr_no: sr, ccms: c.first_hearing_date, hc: r.first_hearing_date });
  }
  const notInHc = db.rows.filter((r) => !hc.has(r.sr_no)).map((r) => ({ id: r.id, sr_no: r.sr_no, case_no: r.case_no }));

  const legacy = (await pool.query(`
    SELECT count(*) FILTER (WHERE legacy_record_count > 1)       AS duplicate_groups,
           coalesce(sum(legacy_record_count - 1) FILTER (WHERE legacy_record_count > 1), 0) AS duplicate_extra_rows,
           count(*) FILTER (WHERE has_assignment_conflict)        AS assignment_conflicts
      FROM court_cases`)).rows[0];
  const legacyFlags = (await pool.query(`
    SELECT count(*) FILTER (WHERE hearing_date_wrong) AS wrong_hearing_dates,
           count(*) FILTER (WHERE petitioner_truncated) AS truncated_names,
           count(*) FILTER (WHERE case_no_stale) AS stale_case_numbers
      FROM legacy_ccms_records`)).rows[0];

  return {
    generated_at: formatIstPg(new Date()),
    as_of: until,
    hc_total: hc.size,
    ccms_total: ccms.size,
    missing_in_ccms_count: missing.length,
    missing_in_ccms: missing,
    in_ccms_not_in_hc_count: notInHc.length,
    in_ccms_not_in_hc: notInHc.slice(0, 100),
    case_no_mismatch_count: caseNoMismatch.length,
    case_no_mismatch: caseNoMismatch.slice(0, 100),
    hearing_date_mismatch_count: hearingMismatch.length,
    hearing_date_mismatch: hearingMismatch.slice(0, 100),
    legacy_data_quality: { ...legacy, ...legacyFlags },
  };
}

// Recover: a full-window ingestion run (inserts what is missing, updates what changed).
function runReconciliation(opts = {}) {
  return runIngestion({ ...opts, mode: 'full', trigger: opts.trigger || 'RECONCILIATION' });
}

async function ingestionHistory({ limit = 50, offset = 0 } = {}) {
  const runs = await pool.query(
    `SELECT id, trigger, source, window_since, window_until, started_at, finished_at, status, attempts,
            raw_records, fetched, inserted, updated, unchanged, routed, unrouted, error_message
       FROM fetch_runs ORDER BY id DESC LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const totals = (await pool.query(
    `SELECT count(*) AS runs, count(*) FILTER (WHERE status = 'SUCCESS') AS success, count(*) FILTER (WHERE status = 'FAILED') AS failed,
            count(*) FILTER (WHERE status = 'SKIPPED') AS skipped, coalesce(sum(inserted), 0) AS inserted,
            coalesce(sum(inserted) FILTER (WHERE trigger = 'RECONCILIATION'), 0) AS recovered_by_reconciliation,
            coalesce(sum(GREATEST(raw_records - fetched, 0)), 0) AS duplicates_in_responses,
            coalesce(sum(unchanged), 0) AS already_stored_skipped,
            (SELECT count(*) FROM court_cases WHERE received_via IN ('AUTO_FETCH', 'RECONCILIATION')) AS cases_received_by_new_ingestion
       FROM fetch_runs`,
  )).rows[0];
  const cp = (await pool.query('SELECT source, last_until, last_run_id, updated_at FROM fetch_checkpoints')).rows;
  return { totals, checkpoints: cp, runs: runs.rows };
}

module.exports = {
  runIngestion, runReconciliation, reconciliationReport, ingestionHistory,
  upsertCase, routePendingCases, applyRouting, CHECKPOINT_SOURCE, LOCK_KEY,
};
