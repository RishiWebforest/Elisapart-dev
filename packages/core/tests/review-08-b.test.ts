// Review 08, probes of file B (docs/reviews/2026-12-03-review-08-review-07-fixes-and-step-5.md, appendix; the
// review's `zzr8-b.test.ts`): the roster: a shift moved onto a past day, the same id in another hotel, an empty copy, undo after the week, editing while removed, the clock change. P-RM, P-RI, P-RE, P-RU, P-RD, P-RT.
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 08 decision 12);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  copyShifts,
  createDepartment,
  createEmployee,
  disconnectDb,
  newId,
  plannedTimes,
  publishWeeks,
  removeShift,
  rosterWeek,
  saveShift,
  setUnitDepartment,
  undoMassUpdate,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import {
  assignRole,
  atTheSameMoment,
  createUnit,
  createUser,
  dayFromToday,
  functionValues,
  moduleLive,
  readerOfTwoHotels,
  system,
} from './helpers';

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
const isDbError = (line: string) => line.includes('non-app-error') || /40P01|40001|deadlock/i.test(line);
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const mondayAhead = (weeks: number) => {
  const d = new Date(`${day(7 * weeks)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
/** Weeks of hotel C (ZXC), each its own. */
let weeksAhead = 2;
const nextMonday = () => mondayAhead((weeksAhead += 1));

type Hotel = { unitId: string; director: string; dep: string };
let superAdmin: string;
let functionId: string;
let frontId: string;
let hotelC: Hotel; // ZXC: P-RM, P-RI (hotel A), P-RD
let hotelD: Hotel; // ZXD: P-RI (hotel B)
let hotelE: Hotel; // ZXE: P-RE
let hotelF: Hotel; // ZXF: P-RU
let hotelG: Hotel; // ZXG: P-RT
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
async function person(hotel: Hotel, last?: string) {
  counter += 1;
  const employee = await createEmployee(await sa(), newId(), {
    employeeNumber: `ZR8B-${tag}-${counter}`,
    firstName: 'Probe',
    lastName: last ?? `Acht B ${counter}`,
    email: `zr8b-${newId()}@example.test`,
    phone: '+49 331 555 9801',
    entryDate: day(-100),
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
const publishedIn = (hotel: Hotel, monday: string, versionNo: number) =>
  system((tx) =>
    tx.publishedShift.findMany({
      where: { rosterVersion: { versionNo, rosterWeek: { unitId: hotel.unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } },
      select: { shiftKey: true, shiftDate: true, startTime: true },
    }),
  );

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  frontId = (await createDepartment(await sa(), newId(), { code: `YF${tag}`.toUpperCase().slice(0, 10), name: `Front B ${tag}` })).id;
  hotelC = await makeHotel('ZXC');
  hotelD = await makeHotel('ZXD');
  hotelE = await makeHotel('ZXE');
  hotelF = await makeHotel('ZXF');
  hotelG = await makeHotel('ZXG');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P-RM ─────────────────────────────────────────────────────────────────

describe('P-RM a shift moved onto a day that has passed by the publication breaks the publication (R-6)', () => {
  // Decision 5 changed what this probe expects: a shift keeps its day and its person, so the Monday move is refused
  // and the week stays publishable. The control changes K's times on Monday instead, and Wednesday publishes it.
  it('P-RM K published on Wednesday; on Monday moved to Tuesday (refused); published on Wednesday 10:00', async () => {
    const C = hotelC;
    // Control: on Monday, K' keeps its day and gets later times; published on Wednesday.
    const mc = nextMonday();
    const pc = await person(C);
    const kc = await saveShift(await as(C.director), newId(), shiftIn(C, pc, plus(mc, 3), { startTime: '14:00', endTime: '22:00' }));
    await publishAs(await as(C.director), C, mc);
    const cChange = await answer(
      saveShift(await at(C.director, berlinDayTime(mc, '09:00')), kc.shift.id, {
        ...shiftIn(C, pc, plus(mc, 3), { startTime: '15:00', endTime: '23:00' }),
        version: kc.shift.version,
      }),
    );
    const cPublish = await answer(publishAs(await at(C.director, berlinDayTime(plus(mc, 2), '10:00')), C, mc));
    const cRows = await publishedIn(C, mc, 2);
    const cK = cRows.find((r) => r.shiftKey === kc.shift.shiftKey);
    const cStart = cK ? `${cK.shiftDate.toISOString().slice(0, 10)} ${cK.startTime}` : 'missing';

    // Probe: moving K's day, or giving it to another person, through the API is refused (decision 5).
    const m = nextMonday();
    const p = await person(C);
    const other = await person(C);
    const k = await saveShift(await as(C.director), newId(), shiftIn(C, p, plus(m, 2), { startTime: '14:00', endTime: '22:00' }));
    await publishAs(await as(C.director), C, m);
    const monday = await at(C.director, berlinDayTime(m, '09:00'));
    const moved = await answer(
      saveShift(monday, k.shift.id, { ...shiftIn(C, p, plus(m, 1), { startTime: '14:00', endTime: '22:00' }), version: k.shift.version }),
    );
    const given = await answer(
      saveShift(monday, k.shift.id, {
        ...shiftIn(C, other, plus(m, 2), { startTime: '14:00', endTime: '22:00' }),
        version: k.shift.version,
      }),
    );
    // Wednesday: a new shift that day publishes; the week is not stuck.
    const wednesday = await at(C.director, berlinDayTime(plus(m, 2), '10:00'));
    await saveShift(wednesday, newId(), shiftIn(C, other, plus(m, 3), { startTime: '14:00', endTime: '22:00' }));
    const published = await answer(publishAs(wednesday, C, m));
    const kNow = (await shiftsIn(C, m)).find((r) => r.id === k.shift.id);
    const obs = `control (later times on Monday): change=${cChange} publish on Wed=${cPublish} K' in v2=${cStart} (expected ${plus(mc, 3)} 15:00) | probe: move Wed->Tue at Mon 09:00=${moved} give to another person=${given} | K still on ${kNow ? kNow.shiftDate.toISOString().slice(0, 10) : 'missing'} | publish at Wed 10:00=${published}`;
    out(`P-RM ${obs}`);
    expect(cChange === 'ok' && cPublish === 'ok' && cStart === `${plus(mc, 3)} 15:00`, `control ${obs}`).toBe(true);
    expect({ moved, given, published, kDay: kNow?.shiftDate.toISOString().slice(0, 10) }, `P-RM ${obs}`).toEqual({
      moved: 'VALIDATION_ERROR:shiftDate.fixed',
      given: 'VALIDATION_ERROR:employeeId.fixed',
      published: 'ok',
      kDay: plus(m, 2),
    });
  });
});

// ── P-RI ─────────────────────────────────────────────────────────────────

describe('P-RI the same id reaches another hotel’s copy or publication (X-19)', () => {
  // KNOWN-ISSUE: review 08, F-11 (P-RI)
  it.fails('P-RI a reader of two hotels (directs B, works in A) sends A’s copy id and publication id for hotel B', async () => {
    const A = hotelC;
    const B = hotelD;
    const reader = await readerOfTwoHotels(B.unitId, A.unitId);
    const directorB = B.director;
    clearGrantCache();
    const a = await person(A);
    const b = await person(B);
    const S = nextMonday();
    const T = nextMonday();
    const T2 = nextMonday();
    const T3 = nextMonday();
    const X1 = nextMonday();
    const X2 = nextMonday();
    const X3 = nextMonday();
    await saveShift(await as(A.director), newId(), shiftIn(A, a, S));
    for (const week of [S, X1, X2, X3]) await saveShift(await as(B.director), newId(), shiftIn(B, b, week));
    // Hotel A: a copy under K and a publication under P.
    const K = newId();
    const copyA = await copyShifts(await as(A.director), K, { unitId: A.unitId, sourceWeekStart: S, targetWeekStart: T, scope: 'WEEK' });
    const P = newId();
    const pubA = await publishAs(await as(A.director), A, S, P);
    const weekA = await weekOf(A, S);
    // The reader, for hotel B, under K and P.
    // A's stored result (same id, same counts, A's person), whatever the order of its keys.
    const sameAsA = (r: Awaited<ReturnType<typeof copyShifts>>) =>
      r.id === copyA.id && r.created === copyA.created && r.skipped === copyA.skipped && r.people.map((x) => x.employeeId).join() === a;
    const readerCopy = await copyShifts(await as(reader), K, {
      unitId: B.unitId,
      sourceWeekStart: S,
      targetWeekStart: T,
      scope: 'WEEK',
    }).then(
      (r) => ({ answer: 'ok', isA: sameAsA(r), created: r.created }),
      (error: unknown) => ({ answer: code(error), isA: false, created: 0 }),
    );
    const bT = (await shiftsIn(B, T)).length;
    const weekX1 = await weekOf(B, X1);
    const readerPub = await publishAs(await as(reader), B, X1, P).then(
      (rows) => ({ answer: 'ok', weeks: rows.map((r) => (r.weekId === weekA.id ? 'A' : r.weekId === weekX1.id ? 'B' : r.weekId)) }),
      (error: unknown) => ({ answer: code(error), weeks: [] as string[] }),
    );
    const x1Latest = (await weekOf(B, X1)).latestVersionNo;
    // The director of B alone (reads only B), under K and P.
    const directorCopy = await copyShifts(await as(directorB), K, {
      unitId: B.unitId,
      sourceWeekStart: S,
      targetWeekStart: T3,
      scope: 'WEEK',
    }).then((r) => `ok isA=${sameAsA(r)} created=${r.created}`, code);
    const weekX2 = await weekOf(B, X2);
    const directorPub = await publishAs(await as(directorB), B, X2, P).then(
      (rows) => `ok weeks=${rows.map((r) => (r.weekId === weekA.id ? 'A' : r.weekId === weekX2.id ? 'B' : r.weekId)).join(',')}`,
      code,
    );
    // Control: new ids work in B.
    const cCopy = await copyShifts(await as(reader), newId(), {
      unitId: B.unitId,
      sourceWeekStart: S,
      targetWeekStart: T2,
      scope: 'WEEK',
    }).then((r) => `ok created=${r.created}`, code);
    const cPub = await answer(publishAs(await as(reader), B, X3));
    const obs = `A: copy K created=${copyA.created}, publication P weeks=${pubA.length} | control (new ids, reader in B): copy=${cCopy} publish=${cPub} | reader copyShifts(K, B)=${readerCopy.answer} answer is A's result=${readerCopy.isA} B's target shifts=${bT} | reader publishWeeks(P, B)=${readerPub.answer} weeks answered=${readerPub.weeks.join(',') || '-'} B week latest version=${x1Latest} | director of B alone: copyShifts(K, B)=${directorCopy} publishWeeks(P, B)=${directorPub}`;
    out(`P-RI ${obs}`);
    expect(cCopy === 'ok created=1' && cPub === 'ok', `control ${obs}`).toBe(true);
    expect(
      {
        copy: readerCopy.answer,
        publication:
          readerPub.answer === 'NOT_FOUND' || (readerPub.answer === 'ok' && readerPub.weeks.every((w) => w === 'B') && x1Latest === 1)
            ? 'NOT_FOUND or B'
            : `${readerPub.answer} ${readerPub.weeks.join(',')}`,
      },
      `P-RI ${obs}`,
    ).toEqual({ copy: 'NOT_FOUND', publication: 'NOT_FOUND or B' });
  });
});

// ── P-RE ─────────────────────────────────────────────────────────────────

describe('P-RE a copy that skips everything becomes the hotel’s latest mass change (R-16)', () => {
  // KNOWN-ISSUE: review 08, F-12 (P-RE)
  it.fails('P-RE an undoable copy A1 into U; then a copy S -> T (published) that skips its only shift', async () => {
    const E = hotelE;
    const dir = () => as(E.director);
    const a = await person(E);
    const S = mondayAhead(4);
    const T = plus(S, 7);
    const U = plus(T, 7);
    await saveShift(await dir(), newId(), shiftIn(E, a, S));
    await saveShift(await dir(), newId(), shiftIn(E, a, T));
    await publishAs(await dir(), E, T);
    const a1 = await copyShifts(await dir(), newId(), { unitId: E.unitId, sourceWeekStart: S, targetWeekStart: U, scope: 'WEEK' });
    const uBefore = (await rosterWeek(await dir(), E.unitId, U)).undo;
    const empty = await copyShifts(await dir(), newId(), {
      unitId: E.unitId,
      sourceWeekStart: S,
      targetWeekStart: T,
      scope: 'WEEK',
      conflictMode: 'SKIP',
    });
    const tView = await rosterWeek(await dir(), E.unitId, T);
    const uAfter = (await rosterWeek(await dir(), E.unitId, U)).undo;
    let undoEmpty = 'not offered';
    let tUnpublishedAfter = tView.week?.hasUnpublishedChanges ?? null;
    if (tView.undo?.available) {
      undoEmpty = await answer(undoMassUpdate(await dir(), empty.id));
      tUnpublishedAfter = (await rosterWeek(await dir(), E.unitId, T)).week?.hasUnpublishedChanges ?? null;
    }
    const undoA1 = await answer(undoMassUpdate(await dir(), a1.id));
    const obs = `control: A1 (copy into U) created=${a1.created} undo before=${JSON.stringify(uBefore && { isA1: uBefore.id === a1.id, available: uBefore.available })} | empty copy S->T: created=${empty.created} skipped=${empty.skipped} | T.undo=${JSON.stringify(tView.undo && { isEmptyCopy: tView.undo.id === empty.id, available: tView.undo.available })} T unpublished before=${tView.week?.hasUnpublishedChanges} | U.undo after (A1)=${JSON.stringify(uAfter && { isA1: uAfter.id === a1.id, available: uAfter.available })} | undo of the empty copy=${undoEmpty} T unpublished after=${tUnpublishedAfter} | undo A1 at the end=${undoA1}`;
    out(`P-RE ${obs}`);
    expect(
      a1.created === 1 && uBefore?.id === a1.id && uBefore.available === true && empty.created === 0 && empty.skipped === 1,
      `control ${obs}`,
    ).toBe(true);
    expect(
      {
        emptyCopyUndoOffered: Boolean(tView.undo?.available),
        a1StillUndoable: Boolean(uAfter?.id === a1.id && uAfter.available),
        tUnpublishedAfter,
      },
      `P-RE ${obs}`,
    ).toEqual({ emptyCopyUndoOffered: false, a1StillUndoable: true, tUnpublishedAfter: false });
  });
});

// ── P-RU ─────────────────────────────────────────────────────────────────

describe('P-RU undo after the week is over (R-6)', () => {
  // KNOWN-ISSUE: review 08, F-12 (P-RU)
  it.fails('P-RU a copy into week M made on Sunday M+6 12:00; undone on Monday M+7 08:00', async () => {
    const F = hotelF;
    const a = await person(F);
    const M = mondayAhead(4);
    const source = plus(M, -7);
    await saveShift(await as(F.director), newId(), shiftIn(F, a, plus(source, 5)));
    const sunday = berlinDayTime(plus(M, 6), '12:00');
    const copy = await copyShifts(await at(F.director, sunday), newId(), {
      unitId: F.unitId,
      sourceWeekStart: source,
      targetWeekStart: M,
      scope: 'WEEK',
    });
    const copied = (await shiftsIn(F, M))[0];
    if (!copied) throw new Error('setup: nothing copied');
    const monday = berlinDayTime(plus(M, 7), '08:00');
    const view = await rosterWeek(await at(F.director, monday), F.unitId, M);
    const control = await answer(removeShift(await at(F.director, monday), copied.id, { version: copied.version }));
    const undo = await answer(undoMassUpdate(await at(F.director, monday), copy.id));
    const left = (await shiftsIn(F, M)).length;
    const obs = `copy on Sunday 12:00 created=${copy.created} | at Monday 08:00: rosterWeek past=${view.past} undo offered=${JSON.stringify(view.undo && { available: view.undo.available })} control removeShift(copied)=${control} | undoMassUpdate=${undo} shifts left in M=${left}`;
    out(`P-RU ${obs}`);
    expect(copy.created === 1 && control === 'INVALID_STATE', `control ${obs}`).toBe(true);
    expect({ undo, left }, `P-RU ${obs}`).toEqual({ undo: 'INVALID_STATE', left: 1 });
  });
});

// ── P-RD ─────────────────────────────────────────────────────────────────

describe('P-RD a shift edited while it is removed answers a database error', () => {
  // KNOWN-ISSUE: review 08, F-13 (P-RD)
  it.fails(
    'P-RD removeShift(S) and saveShift(S, same day) meet on the held shift row, up to 12 rounds',
    async () => {
      const C = hotelC;
      const p = await person(C);
      const monday = nextMonday();
      const shiftDay = plus(monday, 1);
      const ctx = await as(C.director);
      // Control: one after the other.
      const c = await saveShift(ctx, newId(), shiftIn(C, p, shiftDay));
      const cRemove = await answer(removeShift(ctx, c.shift.id, { version: c.shift.version }));
      const cSave = await answer(
        saveShift(ctx, c.shift.id, { ...shiftIn(C, p, shiftDay, { startTime: '07:00' }), version: c.shift.version }),
      );
      // Probe.
      const lines: string[] = [];
      let dbRounds = 0;
      let helper = 0;
      let n = 0;
      for (; n < 12; n += 1) {
        const s = await saveShift(ctx, newId(), shiftIn(C, p, shiftDay));
        let results: string[];
        try {
          results = await atTheSameMoment(
            (tx) => tx.$queryRawUnsafe(`SELECT 1 AS locked FROM shifts WHERE id = $1::uuid FOR UPDATE`, s.shift.id),
            [
              () => answer(removeShift(ctx, s.shift.id, { version: s.shift.version })).then((x) => `remove ${x}`),
              () =>
                answer(saveShift(ctx, s.shift.id, { ...shiftIn(C, p, shiftDay, { startTime: '07:00' }), version: s.shift.version })).then(
                  (x) => `save ${x}`,
                ),
            ],
          );
        } catch (error) {
          results = [`helper: ${String(error).slice(0, 80)}`];
          helper += 1;
        }
        lines.push(results.join(' + '));
        if (results.some(isDbError)) {
          dbRounds += 1;
          n += 1;
          break;
        }
      }
      const obs = `control (one after the other): remove=${cRemove} save=${cSave} | same moment: rounds=${n} roundsWithDbError=${dbRounds} helperFailures=${helper} outcomes=${JSON.stringify([...new Set(lines)])}`;
      out(`P-RD ${obs}`);
      expect(cRemove === 'ok' && cSave === 'NOT_FOUND' && helper === 0, `control ${obs}`).toBe(true);
      expect(dbRounds, `P-RD ${obs}`).toBe(0);
    },
    120_000,
  );
});

// ── P-RT ─────────────────────────────────────────────────────────────────

describe('P-RT the spring-forward night (DT-1)', () => {
  // KNOWN-ISSUE: review 08, F-14 (P-RT)
  it.fails('P-RT a shift 02:30-03:15 on 2027-03-28, saved and published on 2027-03-20', async () => {
    const G = hotelG;
    const night = { shiftDate: '2027-03-28', startTime: '02:30', endTime: '03:15', endsNextDay: false };
    const times = plannedTimes(night);
    const pureOk = times.end.getTime() > times.start.getTime();
    const p = await person(G);
    const ctx = await at(G.director, new Date('2027-03-20T12:00:00+01:00'));
    // Control: the same shift on 2027-03-21 (a normal night).
    const cTimes = plannedTimes({ ...night, shiftDate: '2027-03-21' });
    const cSave = await answer(saveShift(ctx, newId(), shiftIn(G, p, '2027-03-21', { startTime: '02:30', endTime: '03:15' })));
    const cPublish = cSave === 'ok' ? await answer(publishAs(ctx, G, '2027-03-15')) : 'not run';
    // Probe.
    const save = await answer(saveShift(ctx, newId(), shiftIn(G, p, '2027-03-28', { startTime: '02:30', endTime: '03:15' })));
    const publish = save === 'ok' ? await answer(publishAs(ctx, G, '2027-03-22')) : 'not run';
    const obs = `pure plannedTimes(2027-03-28 02:30-03:15)=${times.start.toISOString()}..${times.end.toISOString()} end after start=${pureOk} | control 2027-03-21: plannedTimes=${cTimes.start.toISOString()}..${cTimes.end.toISOString()} save=${cSave} publish=${cPublish} | probe 2027-03-28 (now 2027-03-20): save=${save} publish=${publish}`;
    out(`P-RT ${obs}`);
    expect(cSave === 'ok' && cPublish === 'ok' && cTimes.end > cTimes.start, `control ${obs}`).toBe(true);
    expect(
      {
        pureEndAfterStart: pureOk,
        database: save.startsWith('VALIDATION_ERROR') || publish === 'ok' ? 'refused or published' : `${save} / ${publish}`,
      },
      `P-RT ${obs}`,
    ).toEqual({ pureEndAfterStart: true, database: 'refused or published' });
  });
});
