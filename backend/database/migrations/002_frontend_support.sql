-- Phase 3 support (frontend):
--  * DEPUTY_SECRETARY role: read-only view of every department (no such user exists in the dataset,
--    so a clearly marked demo account is added by seeds/003_demo_users.sql, flagged is_demo).
--  * raw_records on fetch_runs: records received before de-duplication (re-sends / overlap).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('CCMS_CELL', 'DEPT_ADMIN', 'SECTION_ASO', 'DEPUTY_SECRETARY'));
ALTER TABLE users ADD CONSTRAINT users_department_required
  CHECK (role IN ('CCMS_CELL', 'DEPUTY_SECRETARY') OR department_id IS NOT NULL);
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE fetch_runs ADD COLUMN IF NOT EXISTS raw_records INT NOT NULL DEFAULT 0;
