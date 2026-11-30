-- Fix round for review 04 (docs/plans/review-04-fixes.md, approved 30 Nov 2026 with the explicit yes for
-- this migration): rule S-7. Signing in ends the session whose cookie the browser still sends and the open
-- sessions of other accounts in the same browser; such a session ends with its own reason. The browser is
-- recognised by its device cookie, whose fingerprint each account's device row carries: the index finds
-- the other accounts' rows of one browser.
-- Undo: drop the index. The enum value stays (PostgreSQL removes no value from an enum); nothing uses it
-- once the code is back.

ALTER TYPE session_end_reason ADD VALUE IF NOT EXISTS 'REPLACED_BY_SIGN_IN';

CREATE INDEX devices_key_hash_idx ON devices (device_key_hash);
