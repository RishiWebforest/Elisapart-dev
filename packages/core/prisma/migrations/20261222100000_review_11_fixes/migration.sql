-- Review 11 fixes (docs/plans/review-11-fixes.md), part 3.

-- F-15: one open request per missing day too: per person, hotel and work day (a missing day has no record key yet).
CREATE UNIQUE INDEX correction_requests_one_open_day ON correction_requests (unit_id, employee_id, work_date)
  WHERE state = 'PENDING' AND target = 'MISSING_RECORD';

-- F-17: while a request is open, what was asked and why stays as asked; completing an automatic request sets both
-- once, together with completed_at. The rest of the guard is as before (20261219120000_time_corrections).
CREATE OR REPLACE FUNCTION app.correction_request_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'PENDING' THEN
    RAISE EXCEPTION 'CORRECTION_ALREADY_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.unit_id, NEW.number, NEW.employee_id, NEW.work_date, NEW.pause_key, NEW.origin, NEW.target, NEW.original_value,
      NEW.requested_by_id, NEW.created_at)
     IS DISTINCT FROM (OLD.unit_id, OLD.number, OLD.employee_id, OLD.work_date, OLD.pause_key, OLD.origin, OLD.target,
      OLD.original_value, OLD.requested_by_id, OLD.created_at)
     OR (OLD.record_key IS NOT NULL AND NEW.record_key IS DISTINCT FROM OLD.record_key)
     OR (OLD.record_key IS NULL AND NEW.record_key IS NOT NULL AND NEW.state <> 'APPROVED') THEN
    RAISE EXCEPTION 'CORRECTION_FIXED_FIELD' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.requested_value, NEW.reason, NEW.completed_at) IS DISTINCT FROM (OLD.requested_value, OLD.reason, OLD.completed_at)
     AND NOT (OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL AND NEW.state = 'PENDING') THEN
    RAISE EXCEPTION 'CORRECTION_FIXED_FIELD' USING ERRCODE = 'P0001';
  END IF;
  -- The decision's columns stay empty while it is open.
  IF NEW.state = 'PENDING' AND (NEW.approved_value, NEW.cause, NEW.decided_by_id, NEW.decided_at, NEW.decider_capacity,
      NEW.decision_reason, NEW.resulting_version_id, NEW.employee_caused_ordinal) IS DISTINCT FROM
      (NULL::jsonb, NULL::correction_cause, NULL::uuid, NULL::timestamptz, NULL::correction_decider_capacity, NULL::text,
       NULL::uuid, NULL::integer) THEN
    RAISE EXCEPTION 'CORRECTION_NOT_DECIDED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

-- F-35 (decision 11): review 10's settings migration gave every out-of-bound row a new row at the bound, also where a
-- later in-bound row of the same hotel and key was already in force, so the hotel lost that later value. Where the
-- round's row is still the newest of its hotel and key, and the row it overrode (the newest before it, not one of the
-- round's) is within the bounds, that value is put back from now. The old statement is left as it is (it has run).
SELECT set_config('app.scope', 'system', false);

INSERT INTO settings (id, key, unit_id, value, effective_from, reason, created_at, created_by_id)
SELECT gen_random_uuid(), r.key, r.unit_id, prev.value, greatest(now(), r.effective_from + interval '1 millisecond'),
       'Review 11 (F-35): the value in force before review 10''s bound row put back', now(), prev.created_by_id
  FROM settings r
  JOIN LATERAL (
    SELECT p.value, p.created_by_id FROM settings p
     WHERE p.key = r.key AND p.unit_id = r.unit_id AND p.effective_from < r.effective_from
       AND p.reason IS DISTINCT FROM 'Review 10 (F-01): brought inside the new bounds'
     ORDER BY p.effective_from DESC LIMIT 1
  ) prev ON true
 WHERE r.reason = 'Review 10 (F-01): brought inside the new bounds'
   AND r.unit_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM settings later WHERE later.key = r.key AND later.unit_id = r.unit_id
                     AND later.effective_from > r.effective_from)
   -- A null value on a hotel row is "use the central value", which is within the bounds.
   AND (prev.value IS NULL
     OR (jsonb_typeof(prev.value) = 'number'
       AND ((r.key = 'auth.kiosk.maxPinFailures' AND (prev.value)::text::int <= 10)
         OR (r.key = 'auth.kiosk.pinPauseSeconds' AND (prev.value)::text::int >= 60))))
   AND true -- (tests narrow the statement to their hotel here)
;

SELECT set_config('app.scope', '', false);
