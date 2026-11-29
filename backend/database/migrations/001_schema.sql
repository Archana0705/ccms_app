-- CCMS schema (PostgreSQL). Design notes from Phase 1 (analysis/findings.md):
--  * One court case = one High Court SR number (sr_no). sr_no is unique and never changes.
--    CNR is shared by a WP and its WMPs; case_no changes from SR/.. to a regular number.
--  * Legacy CCMS rows (including 349 duplicates with conflicting ASOs) are kept unchanged in
--    legacy_ccms_records and linked to their court case - nothing is deleted.
--  * Assignments and status changes are append-only history tables.

CREATE TABLE IF NOT EXISTS departments (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS department_aliases (
  id               SERIAL PRIMARY KEY,
  department_id    INT  NOT NULL REFERENCES departments(id),
  alias            TEXT NOT NULL,
  alias_normalized TEXT NOT NULL UNIQUE,
  source           TEXT NOT NULL DEFAULT 'MANUAL',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  user_id          TEXT PRIMARY KEY,
  role             TEXT NOT NULL CHECK (role IN ('CCMS_CELL', 'DEPT_ADMIN', 'SECTION_ASO')),
  department_id    INT REFERENCES departments(id),
  designation      TEXT,
  mobile_whatsapp  TEXT UNIQUE,
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (role = 'CCMS_CELL' OR department_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS users_department_idx ON users (department_id, role);

-- Fetch job history (one row per ingestion / reconciliation run, including failures).
CREATE TABLE IF NOT EXISTS fetch_runs (
  id             BIGSERIAL PRIMARY KEY,
  trigger        TEXT NOT NULL,             -- CRON | MANUAL | RECONCILIATION | CLI | TEST
  source         TEXT NOT NULL,             -- mock | csv | test
  window_since   TIMESTAMPTZ,
  window_until   TIMESTAMPTZ,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ,
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCESS', 'FAILED', 'SKIPPED')),
  attempts       INT NOT NULL DEFAULT 0,
  fetched        INT NOT NULL DEFAULT 0,
  inserted       INT NOT NULL DEFAULT 0,
  updated        INT NOT NULL DEFAULT 0,
  unchanged      INT NOT NULL DEFAULT 0,
  routed         INT NOT NULL DEFAULT 0,
  unrouted       INT NOT NULL DEFAULT 0,
  error_message  TEXT
);
CREATE INDEX IF NOT EXISTS fetch_runs_started_idx ON fetch_runs (started_at DESC);

-- Checkpoint: advanced only inside the same transaction that stored every fetched record.
CREATE TABLE IF NOT EXISTS fetch_checkpoints (
  source       TEXT PRIMARY KEY,
  last_until   TIMESTAMPTZ NOT NULL,
  last_run_id  BIGINT REFERENCES fetch_runs(id),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS court_cases (
  id                    BIGSERIAL PRIMARY KEY,
  sr_no                 TEXT NOT NULL UNIQUE,          -- natural key (stable)
  cnr                   TEXT NOT NULL,                 -- shared by WP + WMPs, NOT unique
  case_no               TEXT NOT NULL,                 -- current number, changes SR/.. -> WP/..
  previous_case_nos     TEXT[] NOT NULL DEFAULT '{}',
  case_type             TEXT NOT NULL,
  court                 TEXT NOT NULL,
  petitioner_name       TEXT,
  respondents           TEXT,
  -- High Court timestamps (NULL = not provided by the source; never guessed)
  efiled_at             TIMESTAMPTZ,
  registered_sr_at      TIMESTAMPTZ,
  cnr_issued_at         TIMESTAMPTZ,
  marked_govt_at        TIMESTAMPTZ,
  hc_created_at         TIMESTAMPTZ,
  hc_updated_at         TIMESTAMPTZ,
  first_hearing_date    DATE,
  ca_due_date           DATE,
  -- How it reached CCMS
  received_at           TIMESTAMPTZ NOT NULL,
  received_via          TEXT NOT NULL CHECK (received_via IN ('LEGACY_AUTO_FETCH', 'LEGACY_MANUAL_SYNC', 'AUTO_FETCH', 'RECONCILIATION')),
  -- Workflow
  status                TEXT NOT NULL CHECK (status IN ('RECEIVED', 'WITH_DEPARTMENT', 'WITH_ASO', 'COUNTER_FILED')),
  department_id         INT REFERENCES departments(id),
  current_aso_id        TEXT REFERENCES users(user_id),
  routing_method        TEXT,       -- EXACT | ALIAS | FUZZY | RULE | MANUAL | LEGACY_AUTO | LEGACY_CELL | NONE
  routing_confidence    TEXT,       -- HIGH | MEDIUM | NONE
  routing_note          TEXT,
  routing_attempted_at  TIMESTAMPTZ,
  routed_at             TIMESTAMPTZ,
  routed_by             TEXT,
  admin_actioned_at     TIMESTAMPTZ,   -- first ASO assignment by the nodal officer
  aso_first_viewed_at   TIMESTAMPTZ,
  rejected_by_section_at TIMESTAMPTZ,
  reassigned_at         TIMESTAMPTZ,
  sent_for_vetting_at   TIMESTAMPTZ,
  lo_returned_at        TIMESTAMPTZ,
  vetted_at             TIMESTAMPTZ,
  secretary_approved_at TIMESTAMPTZ,
  ca_filed_at           TIMESTAMPTZ,
  -- Data-quality flags carried over from legacy CCMS
  legacy_record_count   INT NOT NULL DEFAULT 0,
  has_assignment_conflict BOOLEAN NOT NULL DEFAULT false,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Workflow invariants enforced by the database
  CONSTRAINT court_cases_dept_matches_status CHECK ((status = 'RECEIVED') = (department_id IS NULL)),
  CONSTRAINT court_cases_aso_when_with_aso   CHECK (status <> 'WITH_ASO' OR current_aso_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS court_cases_cnr_idx      ON court_cases (cnr);
CREATE INDEX IF NOT EXISTS court_cases_case_no_idx  ON court_cases (case_no);
CREATE INDEX IF NOT EXISTS court_cases_status_idx   ON court_cases (status, department_id);
CREATE INDEX IF NOT EXISTS court_cases_dept_idx     ON court_cases (department_id);
CREATE INDEX IF NOT EXISTS court_cases_aso_idx      ON court_cases (current_aso_id);
CREATE INDEX IF NOT EXISTS court_cases_hearing_idx  ON court_cases (first_hearing_date);

-- Every row of the old ccms_cases.csv, unchanged, linked to the court case it belongs to.
CREATE TABLE IF NOT EXISTS legacy_ccms_records (
  legacy_case_id         INT PRIMARY KEY,           -- old CCMS case_id (one per inserted row, not per case)
  court_case_id          BIGINT NOT NULL REFERENCES court_cases(id),
  is_primary             BOOLEAN NOT NULL,          -- earliest-received row of the case
  duplicate_cause        TEXT,
  cnr                    TEXT,
  case_no                TEXT,
  case_type              TEXT,
  court                  TEXT,
  petitioner_name        TEXT,
  respondents            TEXT,
  received_at            TIMESTAMPTZ,
  received_via           TEXT,
  routed_department      TEXT,
  routed_by              TEXT,
  routed_at              TIMESTAMPTZ,
  admin_actioned_at      TIMESTAMPTZ,
  aso_user_id            TEXT REFERENCES users(user_id),
  aso_assigned_at        TIMESTAMPTZ,
  aso_first_viewed_at    TIMESTAMPTZ,
  rejected_by_section_at TIMESTAMPTZ,
  reassigned_at          TIMESTAMPTZ,
  sent_for_vetting_at    TIMESTAMPTZ,
  lo_returned_at         TIMESTAMPTZ,
  vetted_at              TIMESTAMPTZ,
  secretary_approved_at  TIMESTAMPTZ,
  ca_filed_at            TIMESTAMPTZ,
  first_hearing_date     DATE,                      -- as legacy CCMS stored it (may be day/month swapped)
  ca_due_date            DATE,
  hearing_date_wrong     BOOLEAN NOT NULL DEFAULT false,
  petitioner_truncated   BOOLEAN NOT NULL DEFAULT false,
  case_no_stale          BOOLEAN NOT NULL DEFAULT false,
  imported_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS legacy_ccms_case_idx ON legacy_ccms_records (court_case_id);

CREATE TABLE IF NOT EXISTS case_assignments (
  id              BIGSERIAL PRIMARY KEY,
  court_case_id   BIGINT NOT NULL REFERENCES court_cases(id),
  aso_user_id     TEXT NOT NULL REFERENCES users(user_id),
  assigned_by     TEXT,
  assigned_at     TIMESTAMPTZ NOT NULL,
  ended_at        TIMESTAMPTZ,
  end_reason      TEXT,          -- REASSIGNED | REJECTED_BY_SECTION | LEGACY_DUPLICATE_RECORD | RETURNED_TO_CELL
  is_active       BOOLEAN NOT NULL DEFAULT true,
  source          TEXT NOT NULL CHECK (source IN ('LEGACY', 'APP')),
  legacy_case_id  INT REFERENCES legacy_ccms_records(legacy_case_id),
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- At most one active assignment per case; legacy rows imported once.
CREATE UNIQUE INDEX IF NOT EXISTS case_assignments_one_active ON case_assignments (court_case_id) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS case_assignments_legacy_uq  ON case_assignments (legacy_case_id) WHERE legacy_case_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS case_assignments_case_idx ON case_assignments (court_case_id);
CREATE INDEX IF NOT EXISTS case_assignments_user_idx ON case_assignments (aso_user_id);

CREATE TABLE IF NOT EXISTS case_status_history (
  id              BIGSERIAL PRIMARY KEY,
  court_case_id   BIGINT NOT NULL REFERENCES court_cases(id),
  event           TEXT NOT NULL,   -- RECEIVED, ROUTED, ROUTING_UNMATCHED, ASSIGNED, REASSIGNED, REJECTED_BY_SECTION, ...
  from_status     TEXT,
  to_status       TEXT,
  department_id   INT REFERENCES departments(id),
  aso_user_id     TEXT REFERENCES users(user_id),
  actor           TEXT,            -- user id, AUTO, CCMS_CELL, ROUTER, INGESTION ...
  source          TEXT NOT NULL CHECK (source IN ('LEGACY_IMPORT', 'INGESTION', 'ROUTER', 'USER', 'RECONCILIATION')),
  note            TEXT,
  occurred_at     TIMESTAMPTZ NOT NULL,
  legacy_case_id  INT REFERENCES legacy_ccms_records(legacy_case_id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS case_history_case_idx ON case_status_history (court_case_id, occurred_at);
CREATE UNIQUE INDEX IF NOT EXISTS case_history_legacy_uq ON case_status_history (legacy_case_id, event) WHERE legacy_case_id IS NOT NULL;
