// When a push goes out (slice 2b, NT-5, NT-6): the quiet period and the bundle slots as a table, in
// Berlin time, including both daylight-saving nights (plan, Tests "Time").
import { describe, expect, it } from 'vitest';
import {
  bundleSlots,
  inQuietPeriod,
  nextBundleSlot,
  planPush,
  quietPeriodEnd,
  type PushMode,
} from '../../src/platform/notifications/schedule';

const quiet = { start: '00:00', end: '06:00' };
const bundle = { intervalMinutes: 180, anchor: '06:00' };
const at = (iso: string) => new Date(iso);

describe('quiet period', () => {
  it.each([
    // Winter (UTC+1): Berlin clock = UTC + 1 h.
    ['2026-12-01T22:59:00Z', quiet, false], // 23:59
    ['2026-12-01T23:00:00Z', quiet, true], // 00:00
    ['2026-12-02T04:59:00Z', quiet, true], // 05:59
    ['2026-12-02T05:00:00Z', quiet, false], // 06:00
    // Across midnight: 22:00–07:00.
    ['2026-12-01T22:00:00Z', { start: '22:00', end: '07:00' }, true], // 23:00
    ['2026-12-02T05:59:00Z', { start: '22:00', end: '07:00' }, true], // 06:59
    ['2026-12-02T06:00:00Z', { start: '22:00', end: '07:00' }, false], // 07:00
    ['2026-12-01T20:59:00Z', { start: '22:00', end: '07:00' }, false], // 21:59
    // Start equal to end: no quiet period.
    ['2026-12-02T02:00:00Z', { start: '00:00', end: '00:00' }, false],
  ] as const)('%s in %o → %s', (instant, period, expected) => {
    expect(inQuietPeriod(at(instant), period)).toBe(expected);
  });

  it('ends at 06:00 on the clock across both daylight-saving nights', () => {
    // 28 Mar 2027, 01:30 CET: the clock jumps from 02:00 to 03:00; 06:00 CEST is 04:00 UTC.
    expect(quietPeriodEnd(at('2027-03-28T00:30:00Z'), quiet).toISOString()).toBe('2027-03-28T04:00:00.000Z');
    // 31 Oct 2027, 02:30 CEST (before the clock goes back): 06:00 CET is 05:00 UTC.
    expect(quietPeriodEnd(at('2027-10-31T00:30:00Z'), quiet).toISOString()).toBe('2027-10-31T05:00:00.000Z');
    // A summer night: 06:00 CEST.
    expect(quietPeriodEnd(at('2027-07-01T01:00:00Z'), quiet).toISOString()).toBe('2027-07-01T04:00:00.000Z');
  });
});

describe('bundle slots', () => {
  it('every 3 hours from 06:00; every 30 minutes gives 48 slots a day', () => {
    expect(bundleSlots(bundle)).toEqual(['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00']);
    expect(bundleSlots({ intervalMinutes: 30, anchor: '06:00' })).toHaveLength(48);
    expect(bundleSlots({ intervalMinutes: 90, anchor: '06:15' })[0]).toBe('00:15');
  });

  it('the next slot is strictly after the moment', () => {
    expect(nextBundleSlot(at('2026-12-01T09:15:00Z'), bundle).toISOString()).toBe('2026-12-01T11:00:00.000Z'); // 10:15 → 12:00
    expect(nextBundleSlot(at('2026-12-01T11:00:00Z'), bundle).toISOString()).toBe('2026-12-01T14:00:00.000Z'); // 12:00 → 15:00
    expect(nextBundleSlot(at('2026-12-01T20:30:00Z'), bundle).toISOString()).toBe('2026-12-01T23:00:00.000Z'); // 21:30 → 00:00
    // The slot on the night the clock goes back: 03:00 CET (02:00 UTC), after the hour that came twice.
    expect(nextBundleSlot(at('2027-10-31T00:30:00Z'), bundle).toISOString()).toBe('2027-10-31T02:00:00.000Z');
  });
});

describe('when a push goes out (one expected outcome per case)', () => {
  const cases: Array<[string, PushMode, boolean, string, string]> = [
    // [moment (UTC), mode, breaks the quiet period, expected state, expected due (UTC)]
    ['2026-12-01T09:00:00Z', 'IMMEDIATE', false, 'PENDING', '2026-12-01T09:00:00.000Z'], // 10:00
    ['2026-12-01T02:00:00Z', 'IMMEDIATE', false, 'HELD_QUIET_HOURS', '2026-12-01T05:00:00.000Z'], // 03:00 → 06:00
    ['2026-12-01T09:15:00Z', 'BUNDLED', false, 'QUEUED_BUNDLE', '2026-12-01T11:00:00.000Z'], // 10:15 → 12:00
    ['2026-12-01T21:30:00Z', 'BUNDLED', false, 'QUEUED_BUNDLE', '2026-12-02T05:00:00.000Z'], // 22:30 → slot 00:00 is quiet → 06:00
    ['2026-12-01T20:00:00Z', 'BUNDLED', false, 'QUEUED_BUNDLE', '2026-12-02T05:00:00.000Z'], // 21:00 exactly → 06:00
    ['2026-12-01T03:00:00Z', 'BUNDLED', false, 'HELD_QUIET_HOURS', '2026-12-01T05:00:00.000Z'], // 04:00 → 06:00
    ['2026-12-01T02:00:00Z', 'BUNDLED', true, 'PENDING', '2026-12-01T02:00:00.000Z'], // an emergency goes through
    ['2026-12-01T02:00:00Z', 'IMMEDIATE', true, 'PENDING', '2026-12-01T02:00:00.000Z'],
    // Spring night: 00:00 CET is quiet; 06:00 CEST is 04:00 UTC.
    ['2027-03-27T23:00:00Z', 'BUNDLED', false, 'HELD_QUIET_HOURS', '2027-03-28T04:00:00.000Z'],
    ['2027-03-28T01:30:00Z', 'IMMEDIATE', false, 'HELD_QUIET_HOURS', '2027-03-28T04:00:00.000Z'], // 03:30 CEST
  ];
  it.each(cases)('%s %s (emergency %s) → %s at %s', (moment, mode, breaksQuiet, state, due) => {
    const plan = planPush({ now: at(moment), mode, breaksQuiet, quiet, bundle });
    expect({ state: plan.state, due: plan.dueAt.toISOString() }).toEqual({ state, due });
  });

  it('without a quiet period "immediately" is always now', () => {
    const plan = planPush({
      now: at('2026-12-01T02:00:00Z'),
      mode: 'IMMEDIATE',
      breaksQuiet: false,
      quiet: { start: '00:00', end: '00:00' },
      bundle,
    });
    expect(plan.state).toBe('PENDING');
  });
});
