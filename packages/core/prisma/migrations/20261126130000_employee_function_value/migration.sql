-- Slice 2a part 4, decision D-7 and rule E-10 (docs/plans/shared-services-2a.md, approved 26 Nov 2026).
-- An employee's function was free text on the assignment (employee_units.function_title). It becomes a
-- value of the central list `employee-function` (employee_units.function_value_id): every function
-- text that exists today is turned into one central value, texts that differ only in case or outer
-- spaces into the same one, and each assignment points at its value. Nobody's function changes.
-- Undo: add function_title again (text, not null after filling), fill it with the label of each
-- assignment's value, then drop function_value_id. The central values may stay.

-- The list itself is written by the deploy seed after the migrations; the values below need it now.
INSERT INTO master_lists (list_key, label, module, storage, allows_local, review_local, sort_order)
VALUES ('employee-function', '{"de": "Funktionen", "en": "Functions"}', 'hr', 'GENERIC', true, true, 20)
ON CONFLICT (list_key) DO NOTHING;

-- master_values and employee_units have row-level security, forced for the owner too: the statements
-- that read and write their rows run in system scope (as in the migration units_admin).
SELECT set_config('app.scope', 'system', false);

-- One central value per function text, where the list does not hold that name yet. The code is made
-- from the name as the service does (lower case, umlauts written out, everything else a hyphen); two
-- names that end in the same code get a number behind it.
WITH texts AS (
  SELECT DISTINCT ON (lower(btrim(function_title))) btrim(function_title) AS label
    FROM employee_units
   ORDER BY lower(btrim(function_title)), btrim(function_title)
), fresh AS (
  SELECT t.label,
         coalesce(nullif(trim(BOTH '-' FROM left(regexp_replace(
           replace(replace(replace(replace(lower(t.label), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss'),
           '[^a-z0-9]+', '-', 'g'), 50)), ''), 'value') AS base
    FROM texts t
   WHERE NOT EXISTS (
     SELECT 1 FROM master_values v
      WHERE v.list_key = 'employee-function' AND v.unit_id IS NULL AND lower(btrim(v.label)) = lower(t.label))
), numbered AS (
  SELECT label, base,
         row_number() OVER (PARTITION BY base ORDER BY label) AS n,
         row_number() OVER (ORDER BY label) AS position
    FROM fresh
)
INSERT INTO master_values (id, list_key, unit_id, code, label, is_local, sort_order)
SELECT gen_random_uuid(), 'employee-function', NULL,
       CASE WHEN n = 1 THEN base ELSE base || '-m' || n END,
       label, false,
       (SELECT coalesce(max(sort_order), 0) FROM master_values WHERE list_key = 'employee-function' AND unit_id IS NULL) + position * 10
  FROM numbered;

ALTER TABLE employee_units ADD COLUMN function_value_id uuid REFERENCES master_values (id);

UPDATE employee_units eu
   SET function_value_id = v.id
  FROM master_values v
 WHERE v.list_key = 'employee-function' AND v.unit_id IS NULL AND lower(btrim(v.label)) = lower(btrim(eu.function_title));

SELECT set_config('app.scope', '', false);

ALTER TABLE employee_units ALTER COLUMN function_value_id SET NOT NULL;
CREATE INDEX employee_units_function_value_idx ON employee_units (function_value_id);

ALTER TABLE employee_units DROP CONSTRAINT employee_units_function_filled;
ALTER TABLE employee_units DROP COLUMN function_title;
