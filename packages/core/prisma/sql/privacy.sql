-- Privacy (slice 2g part 2; HR-21, HR-22; rules DP-1 to DP-4): the rules on data_access_requests that
-- hold whatever the service does. A request is readable and writable by its person and at group level
-- (the Super Admin, who holds admin.data_export_person; the system). One open request per person.
ALTER TABLE data_access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_access_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS data_access_requests_person ON data_access_requests;
CREATE POLICY data_access_requests_person ON data_access_requests
  USING (app.is_me(subject_user_id) OR app.group_level())
  WITH CHECK (app.is_me(subject_user_id) OR app.group_level());
