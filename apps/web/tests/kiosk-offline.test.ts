// Build step 6, part 4, slice 4d: the reception phone's offline side without a browser. The PIN's check value as the
// portal makes it (PBKDF2-SHA-256 with the phone's salt, `offlineVerifier` in core), the state after kept presses, the
// wrong-PIN count, the list's age, the order of kept presses, and the service worker keeping `/kiosk`.
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GET as serviceWorker } from '@/app/sw.js/route';
import {
  countFailure,
  type KeptPress,
  listUsable,
  type OfflineList,
  type OfflinePerson,
  personOfPin,
  pressMoment,
  stateAfter,
  verifierOf,
} from '@/lib/kiosk-offline';

const salt = randomBytes(32);
const ITERATIONS = 1_000;
const portalValue = (pin: string) => pbkdf2Sync(pin, salt, ITERATIONS, 32, 'sha256').toString('base64url');

const person = (name: string, pin: string, extra: Partial<OfflinePerson> = {}): OfflinePerson => ({
  employeeId: crypto.randomUUID(),
  pinId: crypto.randomUUID(),
  name,
  department: 'Rezeption',
  verifier: portalValue(pin),
  state: 'OFF',
  sinceAt: null,
  ...extra,
});

const list = (people: OfflinePerson[]): OfflineList => ({
  generatedAt: new Date().toISOString(),
  salt: salt.toString('base64url'),
  iterations: ITERATIONS,
  maxAgeHours: 12,
  pinLength: 4,
  maxPinFailures: 3,
  pinPauseSeconds: 60,
  pinFailWindowMinutes: 10,
  people,
});

const press = (who: OfflinePerson, action: KeptPress['action'], at: string): KeptPress => ({
  clientEventId: crypto.randomUUID(),
  employeeId: who.employeeId,
  pinId: who.pinId,
  action,
  deviceRecordedAt: at,
});

describe('the offline PIN check (D-4)', () => {
  it('works out the check value as the portal does and finds the person', async () => {
    expect(await verifierOf('4711', salt.toString('base64url'), ITERATIONS)).toBe(portalValue('4711'));
    const laura = person('Laura Becker', '4711');
    const jonas = person('Jonas Richter', '0815');
    const phone = list([laura, jonas]);
    expect((await personOfPin(phone, '0815'))?.name).toBe('Jonas Richter');
    expect(await personOfPin(phone, '1234')).toBeNull();
    expect(await personOfPin(phone, '47110')).toBeNull();
  });

  it('takes no PIN with a list older than time.offline.maxAgeHours', () => {
    const now = Date.now();
    const kept = { deviceId: 'phone', fetchedAt: now - 11 * 3_600_000, list: list([]) };
    expect(listUsable(kept, now)).toBe(true);
    expect(listUsable({ ...kept, fetchedAt: now - 12 * 3_600_000 }, now)).toBe(false);
    expect(listUsable(null, now)).toBe(false);
  });
});

describe('the state after the kept presses (KIO-02 offline)', () => {
  it('follows the presses of the person only', () => {
    const laura = person('Laura', '1111');
    const other = person('Other', '2222');
    expect(stateAfter(laura, [])).toEqual({ state: 'OFF', sinceAt: null });
    const start = press(laura, 'WORK_START', '2026-12-22T05:32:00.000Z');
    expect(stateAfter(laura, [start, press(other, 'WORK_END', '2026-12-22T05:40:00.000Z')])).toEqual({
      state: 'IN_SERVICE',
      sinceAt: start.deviceRecordedAt,
    });
    const pause = press(laura, 'PAUSE_START', '2026-12-22T09:00:00.000Z');
    expect(stateAfter(laura, [start, pause])).toEqual({ state: 'PAUSE', sinceAt: pause.deviceRecordedAt });
    // After the pause: in service since the work start.
    expect(stateAfter(laura, [start, pause, press(laura, 'PAUSE_END', '2026-12-22T09:30:00.000Z')])).toEqual({
      state: 'IN_SERVICE',
      sinceAt: start.deviceRecordedAt,
    });
    expect(stateAfter(laura, [start, press(laura, 'WORK_END', '2026-12-22T13:30:00.000Z')])).toEqual({ state: 'OFF', sinceAt: null });
  });

  it('starts from the list: in service since the time the list names', () => {
    const since = '2026-12-22T05:00:00.000Z';
    const laura = person('Laura', '1111', { state: 'IN_SERVICE', sinceAt: since });
    const pause = press(laura, 'PAUSE_START', '2026-12-22T09:00:00.000Z');
    expect(stateAfter(laura, [pause, press(laura, 'PAUSE_END', '2026-12-22T09:20:00.000Z')])).toEqual({
      state: 'IN_SERVICE',
      sinceAt: since,
    });
  });
});

describe('wrong PINs offline (T-5)', () => {
  const settings = { maxPinFailures: 3, pinPauseSeconds: 60, pinFailWindowMinutes: 10 };

  it('counts within the window from the first and pauses at the limit', () => {
    const t0 = Date.parse('2026-12-22T08:00:00Z');
    const one = countFailure(null, t0, settings);
    expect(one).toEqual({ count: 1, from: t0, pausedUntil: null });
    const two = countFailure(one, t0 + 60_000, settings);
    expect(two).toEqual({ count: 2, from: t0, pausedUntil: null });
    const three = countFailure(two, t0 + 120_000, settings);
    expect(three.pausedUntil).toBe(t0 + 120_000 + 60_000);
    expect(three.count).toBe(0);
  });

  it('starts again after the window', () => {
    const t0 = Date.parse('2026-12-22T08:00:00Z');
    const two = countFailure(countFailure(null, t0, settings), t0 + 1000, settings);
    expect(countFailure(two, t0 + 11 * 60_000, settings)).toEqual({ count: 1, from: t0 + 11 * 60_000, pausedUntil: null });
  });
});

describe('kept presses', () => {
  it('are never earlier than the press kept before (the server takes them in the order pressed)', () => {
    const laura = person('Laura', '1111');
    const before = press(laura, 'WORK_START', '2026-12-22T08:00:00.000Z');
    expect(pressMoment([before], Date.parse('2026-12-22T07:59:00.000Z'))).toBe(before.deviceRecordedAt);
    expect(pressMoment([before], Date.parse('2026-12-22T08:05:00.000Z'))).toBe('2026-12-22T08:05:00.000Z');
    expect(pressMoment([], Date.parse('2026-12-22T08:05:00.000Z'))).toBe('2026-12-22T08:05:00.000Z');
  });
});

describe('the service worker (decision 13)', () => {
  it('is valid script that keeps /kiosk and the files its page names', async () => {
    const script = await serviceWorker().text();
    // Parses (a syntax error would stop every worker of the portal).
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain("const KIOSK_URL = '/kiosk';");
    expect(script).toContain("'keep-kiosk'");
    const pattern = /html\.matchAll\((\/.+?\/g)\)/.exec(script.slice(script.indexOf('async function keepKiosk')))?.[1];
    // The worker's own pattern, as the browser reads it.
    const files = (0, eval)(pattern ?? '') as RegExp;
    const page =
      String.raw`<script src="/_next/static/chunks/main-1a.js" async></script><link href="/_next/static/css/app.css"/>` +
      String.raw`<link rel="preload" href="/_next/static/media/font.woff2"/>self.__next_f.push([1,"5:I[\"7\",[\"static/chunks/page-2b.js\"],\"KioskApp\"]"])`;
    expect([...page.matchAll(files)].map((m) => '/_next/' + m[1])).toEqual([
      '/_next/static/chunks/main-1a.js',
      '/_next/static/css/app.css',
      '/_next/static/media/font.woff2',
      '/_next/static/chunks/page-2b.js',
    ]);
  });
});
