// Review 08, probes of file A (docs/reviews/2026-12-03-review-08-review-07-fixes-and-step-5.md, appendix; the
// review's `zzr8-a.test.ts`): the roster: internal notes and department heads, the week's history, the confirmations list and its alerts, a change that asks nothing, applying a model, people who left. P-RN, P-RH, P-RA, P-RS, P-RX (2 tests), P-RL a, b, c.
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 08 decision 12);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  AppError,
  applyShiftModel,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  deactivateMasterValue,
  deactivateNow,
  disconnectDb,
  endAssignment,
  linkAccount,
  myOpenShiftChanges,
  newId,
  publishWeeks,
  rosterAcknowledgments,
  rosterWeek,
  saveShift,
  setDepartmentHead,
  setExitDate,
  setShiftModelValues,
  setUnitDepartment,
  shiftModelApplyCandidates,
  type ShiftInput,
} from '../src';
import { fireDueReminders } from '../src/platform/notifications/reminders.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, historyOf, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const HOUR = 3_600_000;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** A Monday some weeks ahead, its own for each use. */
let weeksAhead = 2;
const nextMonday = () => {
  weeksAhead += 1;
  const d = new Date(`${day(7 * weeksAhead)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

let unitA: string; // ZXA
let unitB: string; // ZXB
let superAdmin: string;
let director: string;
let depFront: string;
let depHouse: string;
let depB: string;
let functionId: string;
let headFront: string;
let headHouse: string;
let counter = 0;
const sa = () => as(superAdmin);

async function person(o: { first?: string; last?: string; unitId?: string; dep?: string; account?: boolean } = {}) {
  counter += 1;
  const unitId = o.unitId ?? unitA;
  const employee = await createEmployee(await sa(), newId(), {
    employeeNumber: `ZR8A-${tag}-${counter}`,
    firstName: o.first ?? 'Probe',
    lastName: o.last ?? `Acht A ${counter}`,
    email: `zr8a-${newId()}@example.test`,
    phone: '+49 331 555 9800',
    entryDate: day(-100),
    unitId,
    unitDepartmentId: o.dep ?? (unitId === unitB ? depB : depFront),
    functionValueId: functionId,
  });
  if (!o.account) return { employeeId: employee.id, account: null as string | null };
  const account = await createUser();
  await assignRole(account, 'EMP', unitId);
  await linkAccount(await sa(), employee.id, { version: employee.version, userId: account });
  clearGrantCache();
  return { employeeId: employee.id, account };
}
async function head(dep: string) {
  const p = await person({ dep, account: true, last: `Leitung ${dep === depFront ? 'Vorne' : 'Haus'} ${tag}` });
  await setDepartmentHead(await sa(), newId(), { unitDepartmentId: dep, employeeId: p.employeeId, effectiveFrom: day(0) });
  clearGrantCache();
  return p.account as string;
}
const shift = (employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: unitA,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const weekOf = (monday: string) =>
  system((tx) =>
    tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId: unitA, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
  );
async function publish(monday: string) {
  const week = await weekOf(monday);
  return publishWeeks(await as(director), newId(), { unitId: unitA, weeks: [{ weekId: week.id, version: week.version }] });
}
const starter = async (label: string) =>
  (await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label }, select: { id: true } })))
    .id;
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZXA');
  unitB = await createUnit('ZXB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  const front = await createDepartment(await sa(), newId(), { code: `XF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const house = await createDepartment(await sa(), newId(), { code: `XH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  depFront = (await setUnitDepartment(await sa(), unitA, front.id, true)).inUnit?.unitDepartmentId as string;
  depHouse = (await setUnitDepartment(await sa(), unitA, house.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(await sa(), unitB, front.id, true)).inUnit?.unitDepartmentId as string;
  headFront = await head(depFront);
  headHouse = await head(depHouse);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P-RN ─────────────────────────────────────────────────────────────────

describe('P-RN a department head receives colleagues’ internal notes (R-20)', () => {
  // KNOWN-ISSUE: review 08, F-02 (P-RN)
  it.fails('P-RN the head of Front reads the week with a Front colleague’s draft shift that has an internal note', async () => {
    const monday = nextMonday();
    const colleague = await person({ dep: depFront });
    const note = `Notiz-${tag}`;
    await saveShift(await as(director), newId(), shift(colleague.employeeId, plus(monday, 1), { internalNote: note }));
    const asDirector = JSON.stringify(await rosterWeek(await as(director), unitA, monday));
    const view = await rosterWeek(await as(headFront), unitA, monday);
    const asHead = JSON.stringify(view);
    const own = view.shifts.find((s) => s.employeeId === colleague.employeeId);
    const obs = `control director's rosterWeek contains the note=${asDirector.includes(note)} | head of Front: departments=${view.departments.length} shifts=${view.shifts.length} colleague's shift shown=${Boolean(own)} its internalNote=${JSON.stringify(own?.internalNote ?? null)} note anywhere in the answer=${asHead.includes(note)}`;
    out(`P-RN ${obs}`);
    expect(asDirector.includes(note) && Boolean(own), `control ${obs}`).toBe(true);
    expect(asHead.includes(note), `P-RN ${obs}`).toBe(false);
  });
});

// ── P-RH ─────────────────────────────────────────────────────────────────

describe('P-RH a head reads every department’s draft through the week’s history (R-2, R-17, X-18)', () => {
  // KNOWN-ISSUE: review 08, F-03 (P-RH)
  it.fails('P-RH the head of Front opens the history of a week with a House draft shift', async () => {
    const monday = nextMonday();
    const frontName = `Vorne${tag}`;
    const houseName = `Hausmann${tag}`;
    const front = await person({ dep: depFront, last: frontName });
    const house = await person({ dep: depHouse, last: houseName });
    await saveShift(await as(director), newId(), shift(front.employeeId, plus(monday, 2)));
    await saveShift(await as(director), newId(), shift(house.employeeId, plus(monday, 2), { unitDepartmentId: depHouse }));
    const weekId = (await weekOf(monday)).id;
    const byDirector = JSON.stringify(await historyOf(await as(director), 'RosterWeek', weekId));
    const byHead = await historyOf(await as(headFront), 'RosterWeek', weekId).then(
      (entries) => ({ answer: 'ok', text: JSON.stringify(entries), n: entries.length }),
      (error: unknown) => ({ answer: code(error), text: '', n: 0 }),
    );
    const draft = await rosterWeek(await as(headFront), unitA, monday);
    const headDraftHasHouse = draft.shifts.some((s) => s.employeeId === house.employeeId);
    const obs = `control director's history mentions Front=${byDirector.includes(frontName)} House=${byDirector.includes(houseName)} | head's rosterWeek shows the House shift=${headDraftHasHouse} | head's historyOf(RosterWeek)=${byHead.answer} entries=${byHead.n} mentions Front=${byHead.text.includes(frontName)} mentions House person=${byHead.text.includes(houseName)}`;
    out(`P-RH ${obs}`);
    expect(byDirector.includes(frontName) && byDirector.includes(houseName) && !headDraftHasHouse, `control ${obs}`).toBe(true);
    expect(byHead.answer !== 'ok' || !byHead.text.includes(houseName), `P-RH ${obs}`).toBe(true);
  });
});

// ── P-RA ─────────────────────────────────────────────────────────────────

describe('P-RA department heads read the whole hotel’s confirmations on ADM-06 and get its alerts (X-18)', () => {
  // KNOWN-ISSUE: review 08, F-03 (P-RA)
  it.fails('P-RA the head of House reads ADM-06 of a week where Anna (Front) and Hugo (House) have changes to confirm', async () => {
    const monday = nextMonday();
    const anna = await person({ first: 'Anna', dep: depFront });
    const hugo = await person({ first: 'Hugo', dep: depHouse });
    const a1 = await saveShift(await as(director), newId(), shift(anna.employeeId, plus(monday, 2)));
    const h1 = await saveShift(
      await as(director),
      newId(),
      shift(hugo.employeeId, plus(monday, 2), { startTime: '08:00', endTime: '16:00', unitDepartmentId: depHouse }),
    );
    await publish(monday);
    await saveShift(await as(director), a1.shift.id, {
      ...shift(anna.employeeId, plus(monday, 2)),
      startTime: '07:00',
      version: a1.shift.version,
    });
    await saveShift(await as(director), h1.shift.id, {
      ...shift(hugo.employeeId, plus(monday, 2), { endTime: '16:00', unitDepartmentId: depHouse }),
      startTime: '09:00',
      version: h1.shift.version,
    });
    const [v2] = await publish(monday);
    const changes = await system((tx) =>
      tx.shiftChange.findMany({ where: { rosterWeekId: v2?.weekId, requiresAcknowledgment: true }, orderBy: { createdAt: 'asc' } }),
    );
    const annaChange = changes.find((c) => c.employeeId === anna.employeeId);
    const hugoChange = changes.find((c) => c.employeeId === hugo.employeeId);
    if (!annaChange || !hugoChange || !annaChange.deadlineAt) throw new Error(`setup: changes ${changes.length}`);
    const forHead = await rosterAcknowledgments(await as(headHouse), unitA, monday).then(
      (view) => ({ answer: 'ok', ids: view.rows.map((r) => r.id), names: view.rows.map((r) => r.name) }),
      (error: unknown) => ({ answer: code(error), ids: [] as string[], names: [] as string[] }),
    );
    const forDirector = (await rosterAcknowledgments(await as(director), unitA, monday)).rows.map((r) => r.id);
    // Assert 2: the expiry of Anna's change.
    const later = new Date(annaChange.deadlineAt.getTime() + HOUR);
    const fired = await fireDueReminders({ now: later, only: { entityType: 'ShiftChange', entityId: annaChange.id } });
    await deliverNotifications();
    const told = await system((tx) =>
      tx.notification.findMany({
        where: { eventTypeKey: 'roster.ack.expired', entityId: annaChange.id },
        select: { recipientUserId: true },
      }),
    );
    const headTold = told.some((n) => n.recipientUserId === headHouse);
    const directorTold = told.some((n) => n.recipientUserId === director);
    const obs = `control: head lists Hugo's change=${forHead.ids.includes(hugoChange.id)} director lists both=${forDirector.includes(annaChange.id) && forDirector.includes(hugoChange.id)} director told roster.ack.expired about Anna=${directorTold} | head of House: rosterAcknowledgments=${forHead.answer} rows=${forHead.ids.length} (${forHead.names.join(', ')}) Anna's change listed=${forHead.ids.includes(annaChange.id)} | fireDueReminders(after Anna's deadline)=${JSON.stringify(fired)} expired alerts=${told.length} head told about Anna=${headTold}`;
    out(`P-RA ${obs}`);
    expect(
      forHead.answer === 'ok' &&
        forHead.ids.includes(hugoChange.id) &&
        forDirector.includes(annaChange.id) &&
        forDirector.includes(hugoChange.id) &&
        directorTold,
      `control ${obs}`,
    ).toBe(true);
    expect({ annaListedForHead: forHead.ids.includes(annaChange.id), headToldAboutAnna: headTold }, `P-RA ${obs}`).toEqual({
      annaListedForHead: false,
      headToldAboutAnna: false,
    });
  });
});

// ── P-RS ─────────────────────────────────────────────────────────────────

describe('P-RS a later change that needs no confirmation cancels an open confirmation of a time change (R-9, R-12)', () => {
  const run = async (first: string, third: Partial<ShiftInput>) => {
    const monday = nextMonday();
    const p = await person({ first, account: true });
    const base = shift(p.employeeId, plus(monday, 3), { startTime: '08:00', endTime: '16:00' });
    const s1 = await saveShift(await as(director), newId(), base);
    await publish(monday);
    const s2 = await saveShift(await as(director), s1.shift.id, { ...base, startTime: '10:00', version: s1.shift.version });
    await publish(monday);
    await saveShift(await as(director), s1.shift.id, { ...base, startTime: '10:00', ...third, version: s2.shift.version });
    await publish(monday);
    const changes = await system((tx) =>
      tx.shiftChange.findMany({ where: { employeeId: p.employeeId }, orderBy: { createdAt: 'asc' }, include: { rosterVersion: true } }),
    );
    const open = await myOpenShiftChanges(await as(p.account as string));
    const adm = await rosterAcknowledgments(await as(director), unitA, monday, 'open');
    const c3 = changes.find((c) => c.rosterVersion.versionNo === 3);
    return {
      key: s1.shift.shiftKey,
      open,
      adm,
      c3,
      line: changes
        .map(
          (c) =>
            `v${c.rosterVersion.versionNo}:${c.kind}[${c.changedFields.join(',')}] needsAck=${c.requiresAcknowledgment} superseded=${c.supersededById ? 'yes' : 'no'}`,
        )
        .join(' '),
    };
  };
  // KNOWN-ISSUE: review 08, F-04 (P-RS)
  it.fails('P-RS v1 08:00, v2 start 10:00 (to confirm), v3 only the internal note', async () => {
    const control = await run('Berta', { startTime: '11:00' });
    const probe = await run('Anna', { internalNote: `Nur Notiz ${tag}` });
    const probeOpenForShift = probe.open.filter((c) => c.key === probe.key);
    const obs = `control (v3 changes the start to 11:00): changes ${control.line} | open for the person=${control.open.length} (v${control.open.map((c) => c.versionNo).join(',')}) ADM-06 open=${control.adm.rows.length} | probe (v3 only the note): changes ${probe.line} | myOpenShiftChanges for the shift=${probeOpenForShift.length} ADM-06 open=${probe.adm.rows.length} counts=${JSON.stringify(probe.adm.counts)}`;
    out(`P-RS ${obs}`);
    expect(
      control.open.length === 1 && control.open[0]?.versionNo === 3 && control.adm.rows.length === 1 && probe.c3?.kind === 'CHANGED',
      `control ${obs}`,
    ).toBe(true);
    expect((probeOpenForShift.length >= 1 && probe.adm.rows.length === 1) || probe.c3?.requiresAcknowledgment === true, `P-RS ${obs}`).toBe(
      true,
    );
  });
});

// ── P-RX ─────────────────────────────────────────────────────────────────

describe('P-RX "Apply a model" skips the drawer’s checks (X-21)', () => {
  const values = {
    startTime: '11:00',
    endTime: '19:00',
    endsNextDay: false,
    colour: 'amber' as const,
    defaultUnitDepartmentId: null,
    parameters: {},
  };
  const hotelModel = async (label: string) => {
    const model = await createMasterValue(await as(director), newId(), {
      listKey: 'shift-model',
      label: `${label} ${tag}`,
      unitId: unitA,
      centralMappingId: await starter('Früh'),
    });
    await setShiftModelValues(await as(director), model.id, { ...values, version: 0 });
    return model.id;
  };
  const moveModel = async (modelId: string) =>
    setShiftModelValues(await as(director), modelId, { ...values, startTime: '11:30', endTime: '19:30', version: 1 });
  const rowOf = (id: string) => system((tx) => tx.shift.findUniqueOrThrow({ where: { id }, select: { startTime: true, endTime: true } }));
  const valueVersion = async (id: string) =>
    (await system((tx) => tx.masterValue.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;

  // KNOWN-ISSUE: review 08, F-05 (P-RX)

  it.fails('P-RX a draft shift of a hotel model whose times changed; the model is then switched off', async () => {
    const p = await person();
    const monday = nextMonday();
    // Control 2: without the deactivation, applying works.
    const m2 = await hotelModel('Mittel-Kontrolle');
    const c = await saveShift(
      await as(director),
      newId(),
      shift(p.employeeId, monday, { shiftModelValueId: m2, startTime: '11:00', endTime: '19:00' }),
    );
    await moveModel(m2);
    const cApply = await answer(applyShiftModel(await as(director), newId(), { unitId: unitA, valueId: m2, shiftIds: [c.shift.id] }));
    const cRow = await rowOf(c.shift.id);
    // Probe.
    const m1 = await hotelModel('Mittel-Probe');
    const s = await saveShift(
      await as(director),
      newId(),
      shift(p.employeeId, plus(monday, 1), { shiftModelValueId: m1, startTime: '11:00', endTime: '19:00' }),
    );
    await moveModel(m1);
    const off = await answer(deactivateMasterValue(await sa(), m1, { version: await valueVersion(m1) }));
    const candidate = await shiftModelApplyCandidates(await as(director), m1, unitA).then(
      (r) => String(r.candidates.some((x) => x.id === s.shift.id)),
      code,
    );
    const drawer = await answer(
      saveShift(await as(director), s.shift.id, {
        ...shift(p.employeeId, plus(monday, 1), { shiftModelValueId: m1, startTime: '11:30', endTime: '19:30' }),
        version: s.shift.version,
      }),
    );
    const applied = await answer(applyShiftModel(await as(director), newId(), { unitId: unitA, valueId: m1, shiftIds: [s.shift.id] }));
    const row = await rowOf(s.shift.id);
    const obs = `control: apply without deactivation=${cApply} times=${cRow.startTime}-${cRow.endTime} | deactivateMasterValue=${off} still a candidate=${candidate} control saveShift(drawer, the model's new times)=${drawer} | applyShiftModel on the switched-off model=${applied} shift times after=${row.startTime}-${row.endTime}`;
    out(`P-RX ${obs}`);
    expect(cApply === 'ok' && cRow.startTime === '11:30' && off === 'ok' && drawer.startsWith('VALIDATION_ERROR'), `control ${obs}`).toBe(
      true,
    );
    expect({ applied: applied === 'ok' ? 'ok' : 'refused', times: `${row.startTime}-${row.endTime}` }, `P-RX ${obs}`).toEqual({
      applied: 'refused',
      times: '11:00-19:00',
    });
  });

  // KNOWN-ISSUE: review 08, F-05 (P-RX)

  it.fails('P-RX variant: the person’s assignment in the hotel ends before the shift’s day', async () => {
    // The person's home is hotel B; the assignment in A is a further one, so "End hotel assignment" can end it.
    const q = await person({ unitId: unitB, dep: depB });
    const assignmentId = newId();
    await addAssignment(await sa(), q.employeeId, assignmentId, {
      unitId: unitA,
      unitDepartmentId: depFront,
      functionValueId: functionId,
      effectiveFrom: day(-50),
    });
    const monday = nextMonday();
    const m3 = await hotelModel('Mittel-Ende');
    const s = await saveShift(
      await as(director),
      newId(),
      shift(q.employeeId, plus(monday, 3), { shiftModelValueId: m3, startTime: '11:00', endTime: '19:00' }),
    );
    await moveModel(m3);
    const version = (await system((tx) => tx.employeeUnit.findUniqueOrThrow({ where: { id: assignmentId }, select: { version: true } })))
      .version;
    const ended = await answer(endAssignment(await sa(), q.employeeId, assignmentId, { version, effectiveTo: plus(monday, 1) }));
    clearGrantCache();
    const drawer = await answer(
      saveShift(await as(director), s.shift.id, {
        ...shift(q.employeeId, plus(monday, 3), { shiftModelValueId: m3, startTime: '11:30', endTime: '19:30' }),
        version: s.shift.version,
      }),
    );
    const applied = await answer(applyShiftModel(await as(director), newId(), { unitId: unitA, valueId: m3, shiftIds: [s.shift.id] }));
    const row = await rowOf(s.shift.id);
    const obs = `endAssignment(A, ends ${plus(monday, 1)}, shift on ${plus(monday, 3)})=${ended} control saveShift(drawer, new times)=${drawer} | applyShiftModel=${applied} shift times after=${row.startTime}-${row.endTime}`;
    out(`P-RX-variant ${obs}`);
    expect(ended === 'ok' && drawer === 'VALIDATION_ERROR:employeeId.not_in_hotel', `control ${obs}`).toBe(true);
    expect({ applied: applied === 'ok' ? 'ok' : 'refused', times: `${row.startTime}-${row.endTime}` }, `P-RX-variant ${obs}`).toEqual({
      applied: 'refused',
      times: '11:00-19:00',
    });
  });
});

// ── P-RL ─────────────────────────────────────────────────────────────────

describe('P-RL people who left stay in the roster (R-3)', () => {
  // KNOWN-ISSUE: review 08, F-01 (P-RL-a)
  it.fails('P-RL-a a person deactivated with "deactivate now" is planned next week', async () => {
    const e1 = await person();
    const e3 = await person();
    const off = await answer(
      deactivateNow(await sa(), e1.employeeId, { version: await employeeVersion(e1.employeeId), reason: 'Review 08 probe' }),
    );
    const status = (
      await system((tx) => tx.employee.findUniqueOrThrow({ where: { id: e1.employeeId }, select: { lifecycleStatus: true } }))
    ).lifecycleStatus;
    const assignments = await system((tx) =>
      tx.employeeUnit.findMany({ where: { employeeId: e1.employeeId }, select: { effectiveTo: true } }),
    );
    const target = day(8);
    const control = await answer(saveShift(await as(director), newId(), shift(e3.employeeId, target)));
    const probe = await answer(saveShift(await as(director), newId(), shift(e1.employeeId, target)));
    const obs = `deactivateNow=${off} status=${status} assignment ends=${assignments.map((a) => (a.effectiveTo ? a.effectiveTo.toISOString().slice(0, 10) : 'open')).join(',')} | control E3 (active) on ${target}=${control} | E1 (deactivated) on ${target}=${probe}`;
    out(`P-RL-a ${obs}`);
    expect(off === 'ok' && status === 'DEACTIVATED' && control === 'ok', `control ${obs}`).toBe(true);
    expect(probe, `P-RL-a ${obs}`).toMatch(/^(VALIDATION_ERROR|INVALID_STATE)/);
  });

  // KNOWN-ISSUE: review 08, F-01 (P-RL-b)

  it.fails('P-RL-b a person with an exit date in three days is planned after it', async () => {
    const e2 = await person();
    const exit = await answer(setExitDate(await sa(), e2.employeeId, { version: await employeeVersion(e2.employeeId), exitDate: day(3) }));
    const before = await answer(saveShift(await as(director), newId(), shift(e2.employeeId, day(2))));
    const onExit = await answer(saveShift(await as(director), newId(), shift(e2.employeeId, day(3))));
    const after = await answer(saveShift(await as(director), newId(), shift(e2.employeeId, day(8))));
    const obs = `setExitDate(${day(3)})=${exit} | control shift on ${day(2)}=${before} on the exit day ${day(3)}=${onExit} | shift on ${day(8)} (after the exit)=${after}`;
    out(`P-RL-b ${obs}`);
    expect(exit === 'ok' && before === 'ok', `control ${obs}`).toBe(true);
    expect(after, `P-RL-b ${obs}`).toMatch(/^(VALIDATION_ERROR|INVALID_STATE)/);
  });

  // KNOWN-ISSUE: review 08, F-01 (P-RL-c)

  it.fails('P-RL-c a draft shift of a person whose assignment ended before the week is published', async () => {
    const p = await person({ unitId: unitB, dep: depB, last: `Gegangen ${tag}` });
    const assignmentId = newId();
    await addAssignment(await sa(), p.employeeId, assignmentId, {
      unitId: unitA,
      unitDepartmentId: depFront,
      functionValueId: functionId,
      effectiveFrom: day(-50),
    });
    const colleague = await person();
    const monday = nextMonday();
    await saveShift(await as(director), newId(), shift(p.employeeId, plus(monday, 3)));
    await saveShift(await as(director), newId(), shift(colleague.employeeId, plus(monday, 3)));
    const version = (await system((tx) => tx.employeeUnit.findUniqueOrThrow({ where: { id: assignmentId }, select: { version: true } })))
      .version;
    const ended = await answer(endAssignment(await sa(), p.employeeId, assignmentId, { version, effectiveTo: monday }));
    clearGrantCache();
    const view = await rosterWeek(await as(director), unitA, monday);
    const inPeople = view.people.some((row) => row.employeeId === p.employeeId);
    const inShifts = view.shifts.some((s) => s.employeeId === p.employeeId);
    const published = await publish(monday).then(
      (rows) => ({ answer: 'ok', rows }),
      (error: unknown) => ({ answer: code(error), rows: [] }),
    );
    const rows = await system((tx) =>
      tx.publishedShift.findMany({
        where: { rosterVersion: { rosterWeek: { unitId: unitA, weekStart: new Date(`${monday}T00:00:00Z`) } } },
        select: { employeeId: true },
      }),
    );
    const pPublished = rows.filter((r) => r.employeeId === p.employeeId).length;
    const cPublished = rows.filter((r) => r.employeeId === colleague.employeeId).length;
    const obs = `endAssignment(A, ends ${monday}, shift on ${plus(monday, 3)})=${ended} | rosterWeek(director): people has P=${inPeople} shifts has P's shift=${inShifts} | publish=${published.answer} | published shifts: P=${pPublished} control colleague=${cPublished}`;
    out(`P-RL-c ${obs}`);
    expect(ended === 'ok' && (published.answer !== 'ok' || cPublished === 1), `control ${obs}`).toBe(true);
    expect(published.answer === 'ok' ? pPublished : published.answer.startsWith('non-app-error') ? -1 : 0, `P-RL-c ${obs}`).toBe(0);
  });
});
