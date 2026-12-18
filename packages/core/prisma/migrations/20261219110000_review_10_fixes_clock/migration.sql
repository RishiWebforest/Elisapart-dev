-- Review 10 fixes (docs/plans/review-10-fixes.md), part 2: a clock-out by hand later than the planned end plus the
-- missing-end reminder and the grace (time.session.closeGraceMinutes) is marked, so part 3 offers a correction (F-10,
-- decision 6, D-2).
ALTER TYPE time_auto_closed ADD VALUE IF NOT EXISTS 'LATE_CLOCK_OUT';
