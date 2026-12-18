// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of file R-pure (temporary; the lead reviewer reruns and removes them): pure functions, no database
// writes. P10-QP (the quiet period's end in the second pass of the October hour), P10-SC (a head's departments for a
// scope short of "all"). Each probe states the correct behaviour, so it fails where the defect exists; each has a
// control beside it that passes, and prints one observation line (PROBE_LOG=1).
import { describe, expect, it } from 'vitest';
import { departmentScopeOf } from '../src/modules/roster/scope';
import { berlinTime } from '../src/platform/dates';
import { inQuietPeriod, quietPeriodEnd } from '../src/platform/notifications/schedule';
import type { AuthContext } from '../src/platform/rights/engine/types';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};

// ── P10-QP ───────────────────────────────────────────────────────────────

describe('P10-QP quietPeriodEnd answers a day late in the second pass of the October hour', () => {
  const quiet = { start: '00:00', end: '02:30' };
  const line = (at: string) => {
    const instant = new Date(at);
    const end = quietPeriodEnd(instant, quiet);
    return {
      end,
      text: `at ${at} (Berlin ${berlinTime(instant)}, in quiet=${inQuietPeriod(instant, quiet)}) end=${end.toISOString()} (Berlin ${berlinTime(end)})`,
    };
  };

  it('P10-QP control: at 00:15Z on 31 Oct 2027 (02:15 summer time, first pass) the quiet period 00:00-02:30 ends at 00:30Z', () => {
    const c = line('2027-10-31T00:15:00Z');
    out(`P10-QP control ${c.text}`);
    expect(c.end.toISOString(), `control ${c.text}`).toBe('2027-10-31T00:30:00.000Z');
  });

  it.fails('P10-QP at 01:15Z on 31 Oct 2027 (02:15 winter time, second pass) the quiet period 00:00-02:30 ends at 01:30Z', () => {
    const p = line('2027-10-31T01:15:00Z');
    out(`P10-QP probe ${p.text}`);
    expect(p.end.toISOString(), `P10-QP ${p.text}`).toBe('2027-10-31T01:30:00.000Z');
  });
});

// ── P10-SC ───────────────────────────────────────────────────────────────

describe('P10-SC departmentScopeOf answers the headed departments for a scope short of ALL', () => {
  const UNIT = '01900000-0000-7000-8000-00000000c0de';
  const DEP = '01900000-0000-7000-8000-00000000d0de';
  const RIGHT = 'roster.view_draft';
  /** An AuthContext-shaped object: the one right with these scopes in the one hotel; the reader heads DEP there. */
  const ctxWith = (scopes: string[]) =>
    ({
      principal: { userId: '01900000-0000-7000-8000-0000000000aa', kind: 'INTERNAL', employeeId: null, displayName: 'P10', locale: 'de' },
      grants: {
        units: new Map([[UNIT, new Map([[RIGHT, { scopes, deniedSubjects: [], missing: [] }]])]]),
        group: new Map(),
        unitIds: [UNIT],
        groupLevel: false,
        unitTypes: new Map([[UNIT, 'HOTEL']]),
      },
      now: new Date(),
      headedDepartments: new Map([[UNIT, [DEP]]]),
    }) as unknown as AuthContext;
  const answerFor = (scopes: string[]) => departmentScopeOf(ctxWith(scopes), UNIT, RIGHT);

  it("P10-SC control: ['DEPARTMENT'] gives the headed department, ['ALL'] gives null (every department)", () => {
    const dep = answerFor(['DEPARTMENT']);
    const all = answerFor(['ALL']);
    out(`P10-SC control DEPARTMENT=${JSON.stringify(dep)} ALL=${JSON.stringify(all)}`);
    expect({ dep, all }).toEqual({ dep: [DEP], all: null });
  });

  it.fails("P10-SC ['OWN'], ['SUMMARY'] and no scope give no department", () => {
    const own = answerFor(['OWN']);
    const summary = answerFor(['SUMMARY']);
    const none = answerFor([]);
    out(
      `P10-SC probe OWN=${JSON.stringify(own)} SUMMARY=${JSON.stringify(summary)} none=${JSON.stringify(none)} (headed department ${DEP})`,
    );
    expect(
      { own, summary, none },
      `P10-SC OWN=${JSON.stringify(own)} SUMMARY=${JSON.stringify(summary)} none=${JSON.stringify(none)}`,
    ).toEqual({
      own: [],
      summary: [],
      none: [],
    });
  });
});
