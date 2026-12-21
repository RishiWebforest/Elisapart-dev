// Review 11, probes of agent R, file "web" (temporary; the lead reviewer reruns and removes them): the web's helpers of
// the corrections pages, without the database. P11-36 (shows: a time before the start is the next day's), P11-37 (a
// session's start after midnight on the work day, typed back), P11-38 (the refusals that fall to "error-generic"),
// P11-39 (the hotel a head's pages show without an active hotel). Each probe states the correct behaviour, so it fails
// where the defect exists, with a control next to it that passes; a "shows" probe asserts today's behaviour. One
// `[probe]` line each (PROBE_LOG=1).
import type { AuthContext } from '@elisapart/core';
import { describe, expect, it } from 'vitest';
import { correctionErrorKey } from '../components/time/correction-errors';
import { clockOn, dayOfMoment, momentOn } from '../components/time/correction-values';
import { ApiError } from '../lib/api';
import { formatTime } from '../lib/format';
import { headedUnitOf } from '../server/department-tabs';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const iso = (d: Date | null) => (d ? d.toISOString() : 'null');

describe('P11-36 shows: momentOn and a time before the start', () => {
  it("P11-36 shows: momentOn('2026-12-10', '07:00', start 08:00 that day) is 07:00 of the next day", () => {
    const start = momentOn('2026-12-10', '08:00') as Date;
    const got = momentOn('2026-12-10', '07:00', start);
    out(
      `P11-36 start=${iso(start)} momentOn('2026-12-10','07:00',start)=${iso(got)} (the same day's 07:00 = ${iso(momentOn('2026-12-10', '07:00'))})`,
    );
    expect(iso(got)).toBe('2026-12-11T06:00:00.000Z');
  });
});

describe('P11-37 a start after midnight on the work day, typed back', () => {
  // Restated by review 11 D-4: the screens build a typed time on the day of the value it changes (`dayOfMoment`).
  it("P11-37 momentOn(dayOfMoment(startAt, '2026-12-10'), formatTime(startAt)) is startAt for startAt 2026-12-10T23:30Z (11 Dec 00:30 Berlin)", () => {
    const startAt = '2026-12-10T23:30:00.000Z';
    const typed = formatTime(new Date(startAt));
    const got = momentOn(dayOfMoment(startAt, '2026-12-10'), typed);
    out(`P11-37 formatTime(startAt)=${typed} momentOn('2026-12-10','${typed}')=${iso(got)} startAt=${startAt}`);
    expect(iso(got)).toBe(startAt);
  });

  it('control: a start on the work day itself comes back as it was', () => {
    const startAt = '2026-12-10T07:00:00.000Z';
    const got = momentOn('2026-12-10', formatTime(new Date(startAt)));
    out(`P11-37 control momentOn('2026-12-10','${formatTime(new Date(startAt))}')=${iso(got)}`);
    expect(iso(got)).toBe(startAt);
  });
});

describe('P11-38 the refusals that read as "error-generic"', () => {
  const state = (code: string) => new ApiError('INVALID_STATE', 409, 'refused', [{ field: 'state', code, message: 'refused' }] as never);
  const cases: [string, ApiError][] = [
    ['INVALID_STATE removed', state('removed')],
    ['INVALID_STATE completed.already', state('completed.already')],
    ['INVALID_STATE automatic', state('automatic')],
    ['INVALID_STATE not.automatic', state('not.automatic')],
    ['MODULE_DISABLED', new ApiError('MODULE_DISABLED', 409, 'off')],
  ];

  it('P11-38 each has its own key, not error-generic', () => {
    const keys = cases.map(([name, error]) => `${name} -> ${correctionErrorKey(error)}`);
    out(`P11-38 ${keys.join(' | ')}`);
    expect(cases.filter(([, error]) => correctionErrorKey(error) === 'error-generic').map(([name]) => name)).toEqual([]);
  });

  it('control: entry.changed and already.requested have their keys', () => {
    const a = correctionErrorKey(state('entry.changed'));
    const b = correctionErrorKey(state('already.requested'));
    out(`P11-38 control entry.changed -> ${a} | already.requested -> ${b}`);
    expect([a, b]).toEqual(['error-entry-changed', 'error-already']);
  });
});

describe("P11-39 the hotel a head's pages show without an active hotel", () => {
  const HOTEL_1 = '01a00000-0000-7000-8000-000000000001';
  const HOTEL_2 = '01a00000-0000-7000-8000-000000000002';
  const decide = { scopes: ['DEPARTMENT'], missing: [], deniedSubjects: [] };
  // A context built by hand (no database): heads a department in both hotels; the decide right only in the second.
  const ctx = {
    headedDepartments: new Map([
      [HOTEL_1, ['01a00000-0000-7000-8000-0000000000d1']],
      [HOTEL_2, ['01a00000-0000-7000-8000-0000000000d2']],
    ]),
    grants: {
      unitIds: [HOTEL_1, HOTEL_2],
      units: new Map([
        [HOTEL_1, new Map()],
        [HOTEL_2, new Map([['time.correction_decide', decide]])],
      ]),
      group: new Map(),
    },
  } as unknown as AuthContext;

  // Restated (review 11 F-23): DH-04 names the right it needs; the other "Abteilung" pages keep the first headed hotel.
  it('P11-39 headedUnitOf(ctx, null, decide right) gives the hotel where the head decides (the second)', () => {
    const got = headedUnitOf(ctx, null, 'time.correction_decide');
    out(
      `P11-39 headedUnitOf(ctx, null)=${got === HOTEL_1 ? 'first (no decide right)' : got === HOTEL_2 ? 'second (decide right)' : String(got)}`,
    );
    expect(got).toBe(HOTEL_2);
  });

  it('control: with the second hotel active it gives the second', () => {
    const got = headedUnitOf(ctx, HOTEL_2);
    out(`P11-39 control headedUnitOf(ctx, second)=${got === HOTEL_2 ? 'second' : String(got)}`);
    expect(got).toBe(HOTEL_2);
  });
});

describe('review 11 F-04 (R-3): a time off the work day shows its date', () => {
  it('07:00 of the next day reads "07:00 (11.12.)", a time on the work day without a date', () => {
    expect(clockOn('2026-12-11T06:00:00.000Z', '2026-12-10')).toBe('07:00 (11.12.)');
    expect(clockOn('2026-12-10T15:00:00.000Z', '2026-12-10')).toBe('16:00');
  });
});
