-- Monthly partitions for the append-only logs in schema audit. Partitions live in schema audit_parts,
-- where the app role has no rights at all: rows are reachable only through the parent table, so its
-- grants (and policies) always apply. The worker calls audit.ensure_partitions() monthly; it runs
-- with the owner's rights (SECURITY DEFINER) because the app role may not run DDL.

CREATE SCHEMA IF NOT EXISTS audit;
CREATE SCHEMA IF NOT EXISTS audit_parts;

CREATE OR REPLACE FUNCTION audit.ensure_partitions(parent_table text, months_ahead integer DEFAULT 3) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  first_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  month_start date;
  part_name text;
  created integer := 0;
BEGIN
  -- Only the known log tables: the argument never reaches SQL as free text.
  IF parent_table NOT IN ('security_events', 'entries', 'sensitive_access') THEN
    RAISE EXCEPTION 'unknown audit table %', parent_table;
  END IF;
  IF to_regclass('audit.' || parent_table) IS NULL THEN
    RETURN 0;
  END IF;
  IF months_ahead < 0 OR months_ahead > 36 THEN
    RAISE EXCEPTION 'months_ahead out of range';
  END IF;
  FOR i IN 0..months_ahead LOOP
    month_start := (first_month + make_interval(months => i))::date;
    part_name := parent_table || '_' || to_char(month_start, 'YYYY_MM');
    IF to_regclass('audit_parts.' || part_name) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE audit_parts.%I PARTITION OF audit.%I FOR VALUES FROM (%L) TO (%L)',
        part_name, parent_table, month_start::timestamp AT TIME ZONE 'UTC', (month_start + interval '1 month')::timestamp AT TIME ZONE 'UTC'
      );
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END
$$;
