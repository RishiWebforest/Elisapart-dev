// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of file R-format (temporary; the lead reviewer reruns and removes them): the web's reading of a
// date-and-time field across the clock changes. P10-WF (October's repeated hour: the web takes the second occurrence,
// the core's berlinDayTime the first; review 09 F-05, decision 6), P10-WM (a March time that does not exist), and
// nextClockTime on the October night. The core's answers are hard-coded from review-09-fixes.test.ts part 3
// (berlinDayTime('2027-10-31', '02:30') = 00:30Z, '03:30' = 02:30Z). Each probe states the correct behaviour, so it
// fails where the defect exists; P10-WM is a "shows" probe (no rule says what is correct). Prints one line each
// (PROBE_LOG=1).
import { describe, expect, it } from 'vitest';
import { fromFieldValue, nextClockTime, toFieldValue } from '../lib/format';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const iso = (d: Date) => d.toISOString();

describe("P10-WF the web's fromFieldValue takes the second occurrence of October's repeated hour", () => {
  it("P10-WF control: '2027-10-31T03:30' (after the change) agrees with the core (02:30Z)", () => {
    const web = iso(fromFieldValue('2027-10-31T03:30'));
    out(`P10-WF control fromFieldValue('2027-10-31T03:30')=${web} core berlinDayTime=2027-10-31T02:30:00.000Z`);
    expect(web).toBe('2027-10-31T02:30:00.000Z');
  });

  it.fails("P10-WF fromFieldValue('2027-10-31T02:30') is the first occurrence, as the core's (00:30Z)", () => {
    const at = fromFieldValue('2027-10-31T02:30');
    const line = `fromFieldValue('2027-10-31T02:30')=${iso(at)} (shown back as ${toFieldValue(at)}) core berlinDayTime('2027-10-31','02:30')=2027-10-31T00:30:00.000Z`;
    out(`P10-WF ${line}`);
    expect(iso(at), `P10-WF ${line}`).toBe('2027-10-31T00:30:00.000Z');
  });

  it.fails("P10-WF nextClockTime('02:45') at 00:15Z on 31 Oct 2027 (02:15 summer time) is 00:45Z, half an hour later", () => {
    const next = nextClockTime('02:45', new Date('2027-10-31T00:15:00Z'));
    const line = `nextClockTime('02:45', 2027-10-31T00:15Z)=${iso(next.at)} tomorrow=${next.tomorrow} (minutes ahead=${(next.at.getTime() - Date.parse('2027-10-31T00:15:00Z')) / 60_000})`;
    out(`P10-WF ${line}`);
    expect(iso(next.at), `P10-WF ${line}`).toBe('2027-10-31T00:45:00.000Z');
  });
});

describe('P10-WM a March time that does not exist', () => {
  it("P10-WM shows: fromFieldValue('2027-03-28T02:30') (the clock jumps 02:00 to 03:00) answers an instant, no refusal", () => {
    let answer: string;
    let shownBack = '';
    try {
      const at = fromFieldValue('2027-03-28T02:30');
      answer = iso(at);
      shownBack = toFieldValue(at);
    } catch (error) {
      answer = `threw ${String(error)}`;
    }
    const line = `fromFieldValue('2027-03-28T02:30')=${answer} shown back as ${shownBack || 'n/a'} (the core's berlinDayTime gives 01:30Z, shown 03:30, and its callers refuse it)`;
    out(`P10-WM shows ${line}`);
    // Today's behaviour: an instant, silently another clock time.
    expect(answer, `P10-WM ${line}`).toBe('2027-03-28T01:30:00.000Z');
    expect(shownBack).not.toBe('2027-03-28T02:30');
  });
});
