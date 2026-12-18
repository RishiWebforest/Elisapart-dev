// When a push goes out (slice 2b, rules NT-5 and NT-6). Pure functions of the time and the settings,
// all in Berlin wall-clock time, so the quiet period and the bundle slots follow the clock across the
// daylight-saving nights.
import { berlinDate, berlinDayTime, berlinTime, nextDay } from '../dates';

export interface QuietPeriod {
  /** HH:mm, Berlin. Start equal to end means no quiet period. */
  start: string;
  end: string;
}

export interface BundleRule {
  /** Minutes between slots; a divisor of a day (30, 60, 90, 120, 180). */
  intervalMinutes: number;
  /** HH:mm, Berlin: one of the slots; the others follow from it. */
  anchor: string;
}

export type PushMode = 'IMMEDIATE' | 'BUNDLED';

const minutesOf = (time: string): number => {
  const [hours, minutes] = time.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
};

const clockOf = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Is the Berlin clock inside the quiet period at this instant? The period may run across midnight. */
export function inQuietPeriod(at: Date, quiet: QuietPeriod): boolean {
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return false;
  const now = minutesOf(berlinTime(at));
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** The first instant after `at` at which the Berlin clock shows `time`. */
function nextClock(at: Date, time: string): Date {
  const day = berlinDate(at);
  const first = berlinDayTime(day, time);
  // Review 10 F-15: in the October night the clock shows a time of the repeated hour twice; the second pass counts too.
  const second = new Date(first.getTime() + 3_600_000);
  const candidates = [first, ...(berlinTime(second) === time ? [second] : []), berlinDayTime(nextDay(day), time)];
  return candidates.find((c) => c.getTime() > at.getTime()) as Date;
}

/** When the quiet period that holds `at` ends. */
export function quietPeriodEnd(at: Date, quiet: QuietPeriod): Date {
  return nextClock(at, quiet.end);
}

/** The bundle slots of a Berlin day, as HH:mm, in order. */
export function bundleSlots(rule: BundleRule): string[] {
  const interval = rule.intervalMinutes;
  const first = ((minutesOf(rule.anchor) % interval) + interval) % interval;
  const slots: string[] = [];
  for (let minutes = first; minutes < 24 * 60; minutes += interval) slots.push(clockOf(minutes));
  return slots;
}

/** The first bundle slot after `at`. */
export function nextBundleSlot(at: Date, rule: BundleRule): Date {
  const slots = bundleSlots(rule);
  const day = berlinDate(at);
  for (const candidate of [day, nextDay(day)]) {
    for (const slot of slots) {
      const instant = berlinDayTime(candidate, slot);
      if (instant.getTime() > at.getTime()) return instant;
    }
  }
  // Not reached: a day always has a slot.
  return nextClock(at, slots[0] ?? rule.anchor);
}

export interface PushPlan {
  state: 'PENDING' | 'HELD_QUIET_HOURS' | 'QUEUED_BUNDLE';
  dueAt: Date;
}

/**
 * When a new message's push goes out (NT-5, NT-6):
 * - an event that breaks the quiet period (emergencies, none in 2b): now;
 * - "immediately": now, or at the end of the quiet period if it is on;
 * - "bundled": at the next slot; a slot in the quiet period gives way to the end of the quiet period,
 *   so what waited goes out as one push then.
 */
export function planPush(input: { now: Date; mode: PushMode; breaksQuiet: boolean; quiet: QuietPeriod; bundle: BundleRule }): PushPlan {
  const { now, quiet } = input;
  if (input.breaksQuiet) return { state: 'PENDING', dueAt: now };
  if (input.mode === 'IMMEDIATE') {
    return inQuietPeriod(now, quiet) ? { state: 'HELD_QUIET_HOURS', dueAt: quietPeriodEnd(now, quiet) } : { state: 'PENDING', dueAt: now };
  }
  if (inQuietPeriod(now, quiet)) return { state: 'HELD_QUIET_HOURS', dueAt: quietPeriodEnd(now, quiet) };
  const slot = nextBundleSlot(now, input.bundle);
  // A slot inside the quiet period: wait for its end instead (one push for what waited).
  if (inQuietPeriod(slot, quiet)) return { state: 'QUEUED_BUNDLE', dueAt: quietPeriodEnd(slot, quiet) };
  return { state: 'QUEUED_BUNDLE', dueAt: slot };
}
