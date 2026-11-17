-- 20261117180000_job_run_logs (step 0): JobRunLog from area 02. Append-only for the app role.
-- Pruning after system.jobLog.keepDays comes with the retention role in step 2.

CREATE TYPE job_run_status AS ENUM ('SUCCEEDED', 'FAILED', 'SKIPPED');

CREATE TABLE job_run_logs (
  id          uuid           PRIMARY KEY,
  unit_id     uuid           REFERENCES units (id),
  job_type    text           NOT NULL,
  job_id      uuid,
  started_at  timestamptz(6) NOT NULL,
  finished_at timestamptz(6) NOT NULL CONSTRAINT job_run_logs_finished_after_start CHECK (finished_at >= started_at),
  status      job_run_status NOT NULL,
  summary     jsonb          NOT NULL DEFAULT '{}',
  created_at  timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX job_run_logs_type_started_idx ON job_run_logs (job_type, started_at DESC);
CREATE INDEX job_run_logs_unit_idx ON job_run_logs (unit_id);

REVOKE UPDATE, DELETE ON job_run_logs FROM elisapart_app;

-- Unit rows follow the unit scope; central rows (unit_id null) are system-only until step 1a adds
-- app.group_level() for group-level readers.
ALTER TABLE job_run_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_run_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY job_run_logs_scope ON job_run_logs
  USING (app.is_system() OR unit_id = ANY (app.unit_ids()))
  WITH CHECK (app.is_system() OR unit_id = ANY (app.unit_ids()));
