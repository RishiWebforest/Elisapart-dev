-- Errors and System status (slice 2h part 1; PLAT-58, PLAT-59): the rules that hold whatever the services
-- do. Error groups and their occurrences are read and written at group level (the Super Admin, who holds
-- admin.system_status_view) and by the system, which keeps an error from any failing request. A reply to
-- a problem report follows its report: system administration, and the reporter for their own report.
-- Job run rows without a hotel are readable at group level (decision of 17 Nov 2026); the system alone
-- removes old rows.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['error_groups', 'error_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_group', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (app.group_level()) WITH CHECK (app.group_level())', t || '_group', t);
  END LOOP;
END
$$;

ALTER TABLE problem_report_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_report_replies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS problem_report_replies_report ON problem_report_replies;
CREATE POLICY problem_report_replies_report ON problem_report_replies
  USING (app.group_level() OR EXISTS (SELECT 1 FROM problem_reports r WHERE r.id = report_id AND app.is_me(r.reporter_user_id)))
  WITH CHECK (app.group_level());

DROP POLICY IF EXISTS job_run_logs_scope ON job_run_logs;
DROP POLICY IF EXISTS job_run_logs_read ON job_run_logs;
DROP POLICY IF EXISTS job_run_logs_write ON job_run_logs;
DROP POLICY IF EXISTS job_run_logs_prune ON job_run_logs;
CREATE POLICY job_run_logs_read ON job_run_logs FOR SELECT
  USING (app.is_system() OR (unit_id IS NULL AND app.group_level()) OR unit_id = ANY (app.unit_ids()));
CREATE POLICY job_run_logs_write ON job_run_logs FOR INSERT
  WITH CHECK (app.is_system() OR unit_id = ANY (app.unit_ids()));
CREATE POLICY job_run_logs_prune ON job_run_logs FOR DELETE
  USING (app.is_system());
