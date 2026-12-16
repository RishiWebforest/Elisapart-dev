// Review 09, probes of file B (docs/reviews/2026-12-16-review-09-review-08-fixes.md, appendix; the review's
// `zzr9-b.test.ts`): the roster's shifts and tools. P9-RA (a shift removed and added again under the same id), P9-OC
// (the hour that happens twice in October), P9-CI (a copy id sent again).
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 09 decision 11);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
// Hotels ZZD (P9-RA), ZZE (P9-OC), ZZF (P9-CI).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  applyShiftModel,
  buildAuthContext,
  clearGrantCache,
  copyShifts,
  createDepartment,
  createEmployee,
  disconnectDb,
  newId,
  publishWeeks,
  removeShift,
  saveShift,
  setUnitDepartment,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { momentOf, shiftMinutes } from '../src/modules/roster/shift-models.service';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date): Promise<AuthContext> => ({ ...(await as(userId)), now });
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** A database error (the brief): anything that is not an AppError, and the codes 40P01 and 40001. */
const isDbError = (line: string) => line.startsWith('non-app-error') || /40P01|40001|deadlock/i.test(line);
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
let weeksAhead = 3;
const nextMonday = () => {
  weeksAhead += 1;
  const d = new Date(`${day(7 * weeksAhead)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

type Hotel = { unitId: string; director: string; dep: string };
let superAdmin: string;
let functionId: string;
let frontId: string;
let hotelRA: Hotel; // ZZD
let hotelOC: Hotel; // ZZE
let hotelCI: Hotel; // ZZF
let counter = 0;
const sa = () => as(superAdmin);

async function makeHotel(code: string): Promise<Hotel> {
  const unitId = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const dep = (await setUnitDepartment(await sa(), unitId, frontId, true)).inUnit?.unitDepartmentId as string;
  return { unitId, director, dep };
}
async function person(hotel: Hotel, entryDate = day(-100)) {
  counter += 1;
  const employee = await createEmployee(await sa(), newId(), {
    employeeNumber: `ZR9B-${tag}-${counter}`,
    firstName: 'Probe',
    lastName: `Neun B ${counter}`,
    email: `zr9b-${newId()}@example.test`,
    phone: '+49 331 555 9902',
    entryDate,
    unitId: hotel.unitId,
    unitDepartmentId: hotel.dep,
    functionValueId: functionId,
  });
  return employee.id;
}
const shiftIn = (hotel: Hotel, employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: hotel.unitId,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const weekOf = (hotel: Hotel, monday: string) =>
  system((tx) =>
    tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId: hotel.unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
  );
async function publishAs(ctx: AuthContext, hotel: Hotel, monday: string, id = newId()) {
  const week = await weekOf(hotel, monday);
  return publishWeeks(ctx, id, { unitId: hotel.unitId, weeks: [{ weekId: week.id, version: week.version }] });
}
const shiftsIn = (hotel: Hotel, monday: string) =>
  system((tx) =>
    tx.shift.findMany({
      where: { week: { unitId: hotel.unitId, weekStart: new Date(`${monday}T00:00:00Z`) } },
      orderBy: { shiftDate: 'asc' },
    }),
  );
/** The shifts of the week's latest published version. */
async function latestOf(hotel: Hotel, monday: string) {
  const week = await weekOf(hotel, monday);
  return system((tx) =>
    tx.publishedShift.findMany({
      where: { rosterVersion: { rosterWeekId: week.id, versionNo: week.latestVersionNo } },
      select: { shiftKey: true, shiftDate: true, startTime: true, plannedStartAt: true, plannedEndAt: true },
    }),
  );
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  frontId = (await createDepartment(await sa(), newId(), { code: `Z9B${tag}`.toUpperCase().slice(0, 10), name: `Front Z9B ${tag}` })).id;
  hotelRA = await makeHotel('ZZD');
  hotelOC = await makeHotel('ZZE');
  hotelCI = await makeHotel('ZZF');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P9-RA ────────────────────────────────────────────────────────────────

describe('P9-RA a shift removed and added again under the same id still moves it, and the week gets stuck', () => {
  // Review 09 fixes, part 3 (decision 3): the re-add under K is refused (`INVALID_STATE` `id.removed`), and the week
  // publishes the removal. The control (a new id) is as the review wrote it.
  it('P9-RA K published on Wednesday; on Monday 09:00 removed and saved again under K on Tuesday; published on Wednesday 10:00', async () => {
    const H = hotelRA;
    const dir = () => as(H.director);
    const late = { startTime: '14:00', endTime: '22:00' };
    // Control: the re-add takes a new id.
    const mc = nextMonday();
    const pc = await person(H);
    const kc = await saveShift(await dir(), newId(), shiftIn(H, pc, plus(mc, 2), late));
    await publishAs(await dir(), H, mc);
    const cMonday = await at(H.director, berlinDayTime(mc, '09:00'));
    const cRemove = await answer(removeShift(cMonday, kc.shift.id, { version: kc.shift.version }));
    const cAdd = await answer(saveShift(cMonday, newId(), shiftIn(H, pc, plus(mc, 1), late)));
    const cPublish = await answer(publishAs(await at(H.director, berlinDayTime(plus(mc, 2), '10:00')), H, mc));

    // Probe: the re-add sends K again, without a version.
    const m = nextMonday();
    const p = await person(H);
    const k = await saveShift(await dir(), newId(), shiftIn(H, p, plus(m, 2), late));
    await publishAs(await dir(), H, m);
    const monday = await at(H.director, berlinDayTime(m, '09:00'));
    const removed = await answer(removeShift(monday, k.shift.id, { version: k.shift.version }));
    const readded = await saveShift(monday, k.shift.id, shiftIn(H, p, plus(m, 1), late)).then(
      (r) => `ok id=K day=${r.shift.shiftDate}`,
      code,
    );
    const wednesday = await at(H.director, berlinDayTime(plus(m, 2), '10:00'));
    const published = await answer(publishAs(wednesday, H, m));
    const draftK = (await shiftsIn(H, m)).find((r) => r.id === k.shift.id);
    const removeAtWed = draftK ? await answer(removeShift(wednesday, k.shift.id, { version: draftK.version })) : 'no draft K';
    const publishedAgain = await answer(publishAs(wednesday, H, m));
    const latestVersion = (await weekOf(H, m)).latestVersionNo;

    // Variant (print only): K on Tuesday, removed on Monday and added again under K on Thursday; published on Wednesday.
    const mv = nextMonday();
    const pv = await person(H);
    const kv = await saveShift(await dir(), newId(), shiftIn(H, pv, plus(mv, 1), late));
    await publishAs(await dir(), H, mv);
    const vMonday = await at(H.director, berlinDayTime(mv, '09:00'));
    const vRemoved = await answer(removeShift(vMonday, kv.shift.id, { version: kv.shift.version }));
    const vAdded = await answer(saveShift(vMonday, kv.shift.id, shiftIn(H, pv, plus(mv, 3), late)));
    const vPublished = await publishAs(await at(H.director, berlinDayTime(plus(mv, 2), '10:00')), H, mv).then(
      (rows) => `ok v${rows[0]?.versionNo}`,
      code,
    );
    const vLatest = (await latestOf(H, mv)).filter((r) => r.shiftKey === kv.shift.id).map((r) => r.shiftDate.toISOString().slice(0, 10));
    const vDraft = (await shiftsIn(H, mv)).filter((r) => r.id === kv.shift.id).map((r) => r.shiftDate.toISOString().slice(0, 10));
    const vChange = await system((tx) =>
      tx.shiftChange.findMany({
        where: { shiftKey: kv.shift.id, rosterVersion: { versionNo: 2 } },
        select: { kind: true, changedFields: true, requiresAcknowledgment: true },
      }),
    );

    const obs = `control (re-add with a new id on Tuesday): remove at Mon 09:00=${cRemove} add=${cAdd} publish at Wed 10:00=${cPublish} | probe: K on Wed ${plus(m, 2)} published; at Mon 09:00 removeShift(K)=${removed} saveShift(K, Tue ${plus(m, 1)}, no version)=${readded} | publish at Wed 10:00=${published} | removeShift(K) at Wed=${removeAtWed} | publish again at Wed=${publishedAgain} | latest version=${latestVersion} | variant: K on Tue ${plus(mv, 1)}; Mon remove=${vRemoved} re-add K on Thu ${plus(mv, 3)}=${vAdded}; Wed publish=${vPublished}; latest version holds K on ${vLatest.join(',') || 'no day'}; draft K on ${vDraft.join(',') || 'no day'}; v2 change of K=${JSON.stringify(vChange)}`;
    out(`P9-RA ${obs}`);
    expect(cRemove === 'ok' && cAdd === 'ok' && cPublish === 'ok' && removed === 'ok', `control ${obs}`).toBe(true);
    expect({ readded, published, publishIsDbError: isDbError(published), vAdded }, `P9-RA ${obs}`).toEqual({
      readded: 'INVALID_STATE:id.removed',
      published: 'ok',
      publishIsDbError: false,
      vAdded: 'INVALID_STATE:id.removed',
    });
  }, 90_000);
});

// ── P9-OC ────────────────────────────────────────────────────────────────

describe('P9-OC the hour that happens twice in October is taken as its second occurrence', () => {
  // Review 09 fixes, part 3 (decision 6): fixed in `berlinDayTime`; unmarked.
  it('P9-OC momentOf and shiftMinutes on 2027-10-31; a night shift 2027-10-30 18:00-02:30 saved and published on 2027-10-20', async () => {
    const H = hotelOC;
    const iso = (d: Date) => d.toISOString();
    const pure = {
      moment0230: iso(momentOf('2027-10-31', '02:30')),
      minutes0130to0230: shiftMinutes('2027-10-31', '01:30', '02:30', false),
      night1800to0230: shiftMinutes('2027-10-30', '18:00', '02:30', true),
    };
    const pureControl = { moment0130: iso(momentOf('2027-10-31', '01:30')), moment0330: iso(momentOf('2027-10-31', '03:30')) };
    // Database: now 2027-10-20 12:00 Berlin; the people entered long before.
    const ctx = await at(H.director, berlinDayTime('2027-10-20', '12:00'));
    const p = await person(H, '2026-01-05');
    const q = await person(H, '2026-01-05');
    const night = await saveShift(
      ctx,
      newId(),
      shiftIn(H, p, '2027-10-30', { startTime: '18:00', endTime: '02:30', endsNextDay: true }),
    ).then(
      (r) => ({ answer: 'ok', minutes: r.shift.plannedMinutes, id: r.shift.id }),
      (error: unknown) => ({ answer: code(error), minutes: -1, id: '' }),
    );
    const control = await saveShift(
      ctx,
      newId(),
      shiftIn(H, q, '2027-10-30', { startTime: '22:00', endTime: '06:00', endsNextDay: true }),
    ).then(
      (r) => ({ answer: 'ok', minutes: r.shift.plannedMinutes }),
      (error: unknown) => ({ answer: code(error), minutes: -1 }),
    );
    const published = await answer(publishAs(ctx, H, '2027-10-25'));
    const row = (await latestOf(H, '2027-10-25')).find((r) => r.shiftKey === night.id);
    const end = row ? iso(row.plannedEndAt) : 'missing';
    const start = row ? iso(row.plannedStartAt) : 'missing';
    const obs = `pure: momentOf(2027-10-31, 02:30)=${pure.moment0230} (expected 2027-10-31T00:30:00.000Z) shiftMinutes(31st, 01:30-02:30)=${pure.minutes0130to0230} (expected 60) shiftMinutes(30th, 18:00-02:30 +1)=${pure.night1800to0230} (expected 510) | control pure: momentOf(01:30)=${pureControl.moment0130} momentOf(03:30)=${pureControl.moment0330} | database (now 2027-10-20 12:00): save 18:00-02:30 (+1)=${night.answer} plannedMinutes=${night.minutes} | control 22:00-06:00 (+1)=${control.answer} plannedMinutes=${control.minutes} | publish week 2027-10-25=${published} published planned_start_at=${start} planned_end_at=${end} (expected 2027-10-31T00:30:00.000Z)`;
    out(`P9-OC ${obs}`);
    expect(
      pureControl.moment0130 === '2027-10-30T23:30:00.000Z' &&
        pureControl.moment0330 === '2027-10-31T02:30:00.000Z' &&
        control.answer === 'ok' &&
        control.minutes === 540 &&
        night.answer === 'ok' &&
        published === 'ok',
      `control ${obs}`,
    ).toBe(true);
    expect({ ...pure, plannedMinutes: night.minutes, plannedEndAt: end }, `P9-OC ${obs}`).toEqual({
      moment0230: '2027-10-31T00:30:00.000Z',
      minutes0130to0230: 60,
      night1800to0230: 510,
      plannedMinutes: 510,
      plannedEndAt: '2027-10-31T00:30:00.000Z',
    });
  }, 60_000);
});

// ── P9-CI ────────────────────────────────────────────────────────────────

describe('P9-CI a copy id sent again for other weeks, or as an apply id, answers the earlier copy (X-19)', () => {
  // KNOWN-ISSUE: review 09, F-12 (P9-CI)
  it.fails(
    'P9-CI copy K of week S into T; K again for S into T2; K as the id of applying a model; a new id for S into T2',
    async () => {
      const F = hotelCI;
      const a = await person(F);
      const S = nextMonday();
      const T = nextMonday();
      const T2 = nextMonday();
      // 07:00-15:00, so the model "Früh" (06:30-14:30) would apply to it.
      const s = await saveShift(await sa(), newId(), shiftIn(F, a, S, { startTime: '07:00', endTime: '15:00' }));
      const K = newId();
      const first = await copyShifts(await sa(), K, { unitId: F.unitId, sourceWeekStart: S, targetWeekStart: T, scope: 'WEEK' });
      const again = await copyShifts(await sa(), K, { unitId: F.unitId, sourceWeekStart: S, targetWeekStart: T2, scope: 'WEEK' }).then(
        (r) => `ok id=${r.id === K ? 'K' : r.id} kind=${r.kind} created=${r.created}`,
        code,
      );
      const t2After = (await shiftsIn(F, T2)).length;
      const valueId = (
        await system((tx) =>
          tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label: 'Früh' }, select: { id: true } }),
        )
      ).id;
      const applied = await applyShiftModel(await sa(), K, {
        unitId: F.unitId,
        valueId,
        shifts: [{ id: s.shift.id, version: s.shift.version }],
      }).then((r) => `ok id=${r.id === K ? 'K' : r.id} kind=${r.kind} created=${r.created}`, code);
      const sAfter = (await shiftsIn(F, S)).find((r) => r.id === s.shift.id);
      // Control: a new id copies S into T2.
      const control = await copyShifts(await sa(), newId(), {
        unitId: F.unitId,
        sourceWeekStart: S,
        targetWeekStart: T2,
        scope: 'WEEK',
      }).then((r) => `ok created=${r.created}`, code);
      const obs = `copy K S->T: created=${first.created} kind=${first.kind} | K again S->T2: ${again} T2 shifts after=${t2After} | applyShiftModel(K, Früh, [S's shift]): ${applied} shift in S now ${sAfter?.startTime}-${sAfter?.endTime} | control new id S->T2: ${control}`;
      out(`P9-CI ${obs}`);
      expect(first.created === 1 && control === 'ok created=1', `control ${obs}`).toBe(true);
      expect({ again: again.split(' ')[0], applied: applied.split(' ')[0] }, `P9-CI ${obs}`).toEqual({
        again: 'NOT_FOUND',
        applied: 'NOT_FOUND',
      });
    },
    60_000,
  );
});
