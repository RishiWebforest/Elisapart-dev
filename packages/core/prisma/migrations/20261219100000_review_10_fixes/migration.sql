-- Review 10 fixes (docs/plans/review-10-fixes.md), part 1: the reception phone's PINs (F-01, decision 2).

-- Wrong PINs are counted within a window from the first (auth.kiosk.pinFailWindowMinutes); a right PIN does not
-- reset the count. Null: no wrong PIN counted.
ALTER TABLE kiosk_devices ADD COLUMN pin_fail_window_from timestamptz(6);

SELECT set_config('app.scope', 'system', false);

-- Bounds on a hotel's values: at most 10 failures, a pause of at least 60 seconds. A value outside (now or planned)
-- gets a new row at the bound from the same moment (or from now, for one already running); the history keeps the old.
INSERT INTO settings (id, key, unit_id, value, effective_from, reason, created_at, created_by_id)
SELECT gen_random_uuid(), s.key, s.unit_id,
       to_jsonb(CASE WHEN s.key = 'auth.kiosk.maxPinFailures' THEN 10 ELSE 60 END),
       greatest(s.effective_from, now()) + interval '1 millisecond',
       'Review 10 (F-01): brought inside the new bounds', now(), s.created_by_id
  FROM settings s
 WHERE s.value IS NOT NULL
   AND jsonb_typeof(s.value) = 'number'
   AND ((s.key = 'auth.kiosk.maxPinFailures' AND (s.value)::text::int > 10)
     OR (s.key = 'auth.kiosk.pinPauseSeconds' AND (s.value)::text::int < 60));

SELECT set_config('app.scope', '', false);
