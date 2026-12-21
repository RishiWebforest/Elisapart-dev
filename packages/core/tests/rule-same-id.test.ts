// Rule X-19 (review 04, decision 7): a record made under an id from the page answers plainly when that id
// exists already. This test walks every route that creates a record under a new id (`newIdParams` in
// apps/web; a PUT, or since review 08 F-11 a POST that takes one): the same request twice at the same moment gives one
// record and two declared answers, never
// a database error; the id of a record the caller cannot see answers "not found". A route that is not in
// the table below fails the first test, so a new module cannot leave itself out.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  addLocationNote,
  assignRole as giveRole,
  changeBank,
  changeSalary,
  changeTerms,
  createPersonnelDocument,
  fileCertificate,
  enterDataRequest,
  grantRight,
  requestPersonExport,
  setWorkingTimeModelValues,
  announceUpload,
  AppError,
  buildAuthContext,
  changeOwnBank,
  createOwnDocument,
  createLocation,
  setFixedSubstitute,
  startRepresentation,
  clearGrantCache,
  createAccount,
  createDepartment,
  createEmployee,
  createHotel,
  createMasterValue,
  createRole,
  createSeries,
  createTask,
  createTemplate,
  disconnectDb,
  grantSupportAccess,
  newId,
  recordBackupRun,
  recordRestoreTest,
  reportProblem,
  requestExport,
  requestMyData,
  saveProcessor,
  saveShift,
  commentDraft,
  copyShifts,
  publishWeeks,
  registerKioskDevice,
  assignPin,
  clock,
  identify,
  setStatus,
  setStatusAtKiosk,
  syncOffline,
  addHotelHoliday,
  setStatusFor,
  requestCorrection,
  editRecord,
  applyShiftModel,
  setShiftModelValues,
  savePushSubscription,
  saveView,
  setDepartmentHead,
  setHold,
  setUnitDepartment,
  startImport,
  writeComment,
} from '../src';
import { berlinDate, berlinDayTime } from '../src/platform/dates';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const ROUNDS = 12;
const fresh = { stepUpAt: new Date() };
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

let unitA: string;
let unitB: string;
let admin: string;
let directorA: string;
let directorB: string;
let anna: string;
let berta: string;
let support: string;
let taskA: string;
let taskB: string;
let departmentA: string;
let functionId: string;
let backupRun: string;
/** Step 3: the employees linked to anna (hotel A) and berta (hotel B), and one department of hotel A per round to head. */
let annaEmployee: string;
let bertaEmployee: string;
/** Step 6, part 2: each hotel's reception phone and the PIN of the person in service there (anna in A, berta in B). */
const phones = new Map<string, { deviceId: string; pin: string }>();
let besprechung: string;
/** Step 6, part 4: a person of hotel A whose offline presses each round sends (one session ten minutes long). */
let syncer: { employeeId: string; pinId: string };
let departmentB: string;
const headDepartments: string[] = [];
/** Step 3, part 3: one employee with an account per round, to be represented. */
const principals: string[] = [];
const roles = new Map<string, string>();
const tag = Date.now().toString(36).slice(-5);
/** A Monday three weeks ahead (step 5, part 3): the week the department comments are written on. */
const commentMonday = (() => {
  const day = new Date(`${dayFromToday(21)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
})();

/** Step 6, part 2: a status set on the hotel's reception phone by the person in service there, at the real moment. */
async function atPhone(unitId: string, id: string) {
  const phone = phones.get(unitId) as { deviceId: string; pin: string };
  const kiosk = { deviceId: phone.deviceId, unitId, now: new Date() };
  const { ticket } = await identify(kiosk, phone.pin);
  return setStatusAtKiosk(kiosk, id, { ticket, kind: 'OUT_OF_HOUSE', returnInMinutes: 30 });
}

/**
 * Step 6, part 4: a batch from the hotel's phone: the syncer's session of ten minutes, round n from 300 - 20n minutes
 * ago (each round's after the one before). In hotel B the presses are refused (the syncer does not work there): still a
 * batch.
 */
async function offlineBatch(unitId: string, id: string, n: number) {
  const phone = phones.get(unitId) as { deviceId: string; pin: string };
  const now = new Date();
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const press = (action: 'WORK_START' | 'WORK_END', at: Date) => ({
    clientEventId: newId(),
    employeeId: syncer.employeeId,
    pinId: syncer.pinId,
    action,
    deviceRecordedAt: at,
  });
  return syncOffline({ deviceId: phone.deviceId, unitId, now }, id, {
    sentAt: now,
    events: [press('WORK_START', ago(300 - 20 * n)), press('WORK_END', ago(290 - 20 * n))],
  });
}

interface Row {
  /** The route under apps/web/app/api/v1 that takes the new id. */
  route: string;
  /** The table the record lands in, to count it. */
  table: string;
  /** The column that holds the id (review 08, F-11: a publication's versions carry it as `publication_id`). */
  column?: string;
  /** Creates the record under `id`; `n` is different in every round (names, codes). */
  make: (id: string, n: number) => Promise<unknown>;
  /**
   * What the second of two same-moment requests may answer besides the record. Empty: both get the record.
   * (A second export while one runs is its own rule, EX-1.)
   */
  alsoAllowed?: string[];
  /** The same call with an id that is a record of someone the caller cannot see: answers NOT_FOUND. */
  foreign?: () => Promise<{ id: string; again: (id: string) => Promise<unknown> }>;
  /**
   * Review 11 F-38: the person whose lock the route takes first, and a round of its own: the same request twice is also
   * played with a real hold (both seen waiting on that lock, then let go together).
   */
  held?: { employee: () => string; round: number };
}

const ownBank = (n: number) => ({ accountHolder: `Probe ${n}`, iban: 'DE89 3704 0044 0532 0130 00' });
/** Step 6, part 3: a day's session from 08:00 to 12:00 in Berlin. */
const session = (day: string) => ({ startAt: berlinDayTime(day, '08:00').toISOString(), endAt: berlinDayTime(day, '12:00').toISOString() });
const missingDay = (unitId: string, day: string) => ({
  unitId,
  workDate: day,
  target: 'MISSING_RECORD' as const,
  requestedValue: { ...session(day), pauses: [] },
  reason: 'Vergessen',
});
const enteredDay = (unitId: string, employeeId: string, day: string) => ({
  unitId,
  employeeId,
  workDate: day,
  changes: session(day),
  cause: 'ADMIN' as const,
  reason: 'Nachgetragen',
});

const ownDocument = async () =>
  (
    await system((tx) =>
      tx.masterValue.findFirstOrThrow({ where: { listKey: 'document-type', code: 'schulungsnachweis' }, select: { id: true } }),
    )
  ).id;

/** Review 08, F-11: Mondays some weeks ahead for the roster's POST routes, and work prepared once per round. */
const mondayIn = (weeks: number) => {
  const day = new Date(`${dayFromToday(7 * weeks)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};
const plusDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const copySource = mondayIn(6);
const publicationWeek = mondayIn(9);
const applyWeek = mondayIn(10);
const once = <T>(make: (n: number) => Promise<T>) => {
  const made = new Map<number, Promise<T>>();
  return (n: number) => {
    if (!made.has(n)) made.set(n, make(n));
    return made.get(n) as Promise<T>;
  };
};
const rosterWeekOf = (unitId: string, monday: string) =>
  system((tx) => tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } }));
const shiftFor = (unitId: string, employeeId: string, shiftDate: string, startTime = '06:30') => ({
  unitId,
  employeeId,
  shiftDate,
  startTime,
  endTime: '14:30',
  endsNextDay: false,
});
/** Each round: a new shift in the publication week (a minute later every round), so there is something to publish. */
const publicationReady = once(async (n: number) =>
  saveShift(await as(directorA), newId(), shiftFor(unitA, annaEmployee, plusDays(publicationWeek, 1), `06:${String(n).padStart(2, '0')}`)),
);
/** Each round: a hotel model of A with a draft shift, then moved, so the shift is a candidate. */
const applyReady = once(async (n: number) => {
  const starter = await system((tx) =>
    tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label: 'Früh' }, select: { id: true } }),
  );
  const model = await createMasterValue(await as(directorA), newId(), {
    listKey: 'shift-model',
    label: `Gleich ${tag} ${n}`,
    unitId: unitA,
    centralMappingId: starter.id,
  });
  const values = {
    startTime: '11:00',
    endTime: '19:00',
    endsNextDay: false,
    colour: 'amber' as const,
    defaultUnitDepartmentId: null,
    parameters: {},
  };
  await setShiftModelValues(await as(directorA), model.id, { ...values, version: 0 });
  const saved = await saveShift(await as(directorA), newId(), {
    ...shiftFor(unitA, annaEmployee, plusDays(applyWeek, n % 7), '11:00'),
    endTime: '19:00',
    shiftModelValueId: model.id,
  });
  await setShiftModelValues(await as(directorA), model.id, { ...values, startTime: '11:30', endTime: '19:30', version: 1 });
  return { valueId: model.id, shift: saved.shift };
});

const rows: Row[] = [
  {
    // Review 08, F-11: a copy (step 5, part 3, R-15) under the page's id; an id used in hotel B answers "not found" in A.
    route: 'admin/roster/copies/[id]',
    table: 'roster_mass_updates',
    make: async (id) =>
      copyShifts(await as(directorA), id, {
        unitId: unitA,
        sourceWeekStart: copySource,
        targetWeekStart: plusDays(copySource, 7),
        scope: 'WEEK',
      }),
    foreign: async () => {
      const id = newId();
      await copyShifts(await as(directorB), id, {
        unitId: unitB,
        sourceWeekStart: copySource,
        targetWeekStart: plusDays(copySource, 7),
        scope: 'WEEK',
      });
      return {
        id,
        again: async (same) =>
          copyShifts(await as(directorA), same, {
            unitId: unitA,
            sourceWeekStart: copySource,
            targetWeekStart: plusDays(copySource, 7),
            scope: 'WEEK',
          }),
      };
    },
  },
  {
    // Review 08, F-11: a publication (step 5, part 2, R-8); its versions carry the id. No "foreign" check: a publication
    // id is not unique on its own (one row per week) and row-level security hides hotel B's versions from a director of
    // A alone, so that director publishes A's weeks under it; a reader of two hotels gets "not found" (probe P-RI).
    route: 'admin/roster/publications/[id]',
    table: 'roster_versions',
    column: 'publication_id',
    make: async (id, n) => {
      await publicationReady(n);
      const week = await rosterWeekOf(unitA, publicationWeek);
      return publishWeeks(await as(directorA), id, { unitId: unitA, weeks: [{ weekId: week.id, version: week.version }] });
    },
  },
  {
    // Review 08, F-11: a model applied to drafts (step 5, part 3, R-14) under the page's id.
    route: 'admin/roster/model-applications/[id]',
    table: 'roster_mass_updates',
    make: async (id, n) => {
      const ready = await applyReady(n);
      return applyShiftModel(await as(directorA), id, {
        unitId: unitA,
        valueId: ready.valueId,
        shifts: [{ id: ready.shift.id, version: ready.shift.version }],
      });
    },
  },
  {
    // Step 5, part 3 (R-17): a comment on the draft of a department, its body new in every round.
    route: 'department/roster-draft/comments/[id]',
    table: 'roster_draft_comments',
    make: async (id, n) =>
      commentDraft(await as(directorA), id, {
        unitId: unitA,
        weekStart: commentMonday,
        unitDepartmentId: departmentA,
        body: `Kommentar ${n}`,
      }),
    foreign: async () => {
      const id = newId();
      await commentDraft(await as(directorB), id, {
        unitId: unitB,
        weekStart: commentMonday,
        unitDepartmentId: departmentB,
        body: 'Fremd',
      });
      return {
        id,
        again: async (same) =>
          commentDraft(await as(directorA), same, {
            unitId: unitA,
            weekStart: commentMonday,
            unitDepartmentId: departmentA,
            body: 'Wieder',
          }),
      };
    },
  },
  {
    // Step 5, part 1 (R-7): a draft shift of hotel A; the week is made by the first one.
    route: 'admin/roster/shifts/[id]',
    table: 'shifts',
    make: async (id) =>
      saveShift(await as(directorA), id, {
        unitId: unitA,
        employeeId: annaEmployee,
        shiftDate: dayFromToday(8),
        startTime: '06:30',
        endTime: '14:30',
        endsNextDay: false,
      }),
    foreign: async () => {
      const id = newId();
      const shift = { shiftDate: dayFromToday(8), startTime: '06:30', endTime: '14:30', endsNextDay: false };
      await saveShift(await as(directorB), id, { unitId: unitB, employeeId: bertaEmployee, ...shift });
      return { id, again: async (same) => saveShift(await as(directorA), same, { unitId: unitA, employeeId: annaEmployee, ...shift }) };
    },
  },
  {
    // Step 6, part 1 (T-1): a reception phone of hotel A registered under the page's id; the same id again answers the
    // phone without a key. A phone of hotel B under that id answers "not found" in A.
    route: 'kiosk/devices/[id]',
    table: 'kiosk_devices',
    make: async (id, n) =>
      registerKioskDevice(await as(directorA), id, { unitId: unitA, name: `Empfang ${n}`, idleReturnSeconds: 20, displayLocale: 'de' }),
    foreign: async () => {
      const id = newId();
      const phone = { name: 'Empfang', idleReturnSeconds: 20, displayLocale: 'de' };
      await registerKioskDevice(await as(directorB), id, { unitId: unitB, ...phone });
      return { id, again: async (same) => registerKioskDevice(await as(directorA), same, { unitId: unitA, ...phone }) };
    },
  },
  {
    // Step 6, part 2 (T-13): anna's own status in hotel A, where she is in service; each round replaces the one before.
    // berta's status in hotel B under that id answers "not found" to anna.
    route: 'time/status/[id]',
    table: 'presence_status_entries',
    make: async (id, n) => setStatus(await as(anna), id, { unitId: unitA, kind: 'OUT_OF_HOUSE', note: `Probe ${n}` }),
    foreign: async () => {
      const id = newId();
      await setStatus(await as(berta), id, { unitId: unitB, kind: 'OUT_OF_HOUSE' });
      return { id, again: async (same) => setStatus(await as(anna), same, { unitId: unitA, kind: 'OUT_OF_HOUSE' }) };
    },
  },
  {
    // Step 6, part 3 (T-18): anna asks for a missing day in hotel A, each round another day without a shift. berta's
    // request in hotel B under that id answers "not found" to anna.
    route: 'time/corrections/[id]',
    table: 'correction_requests',
    make: async (id, n) => requestCorrection(await as(anna), id, missingDay(unitA, dayFromToday(-2 - n))),
    held: { employee: () => annaEmployee, round: -1 },
    foreign: async () => {
      const id = newId();
      await requestCorrection(await as(berta), id, missingDay(unitB, dayFromToday(-2)));
      return { id, again: async (same) => requestCorrection(await as(anna), same, missingDay(unitA, dayFromToday(-20))) };
    },
  },
  {
    // Step 6, part 3 (T-24): the director of hotel A enters a missing day of anna's under a new record key, each round
    // another day. A key of hotel B's answers "not found" to the director of A.
    route: 'admin/time/records/[recordKey]',
    table: 'time_records',
    column: 'record_key',
    make: async (id, n) => editRecord(await as(directorA), id, enteredDay(unitA, annaEmployee, dayFromToday(-14 - n))),
    held: { employee: () => annaEmployee, round: ROUNDS },
    foreign: async () => {
      const id = newId();
      await editRecord(await as(directorB), id, enteredDay(unitB, bertaEmployee, dayFromToday(-14)));
      return { id, again: async (same) => editRecord(await as(directorA), same, enteredDay(unitA, annaEmployee, dayFromToday(-27))) };
    },
  },
  {
    // Step 6, part 2 (T-14): the director of hotel A sets a temporary status for anna.
    route: 'admin/time/status/[id]',
    table: 'presence_status_entries',
    make: async (id) =>
      setStatusFor(await as(directorA), id, { employeeId: annaEmployee, unitId: unitA, kind: 'TEMPORARY', labelValueId: besprechung }),
    foreign: async () => {
      const id = newId();
      const status = { kind: 'TEMPORARY' as const, labelValueId: besprechung };
      await setStatusFor(await as(directorB), id, { employeeId: bertaEmployee, unitId: unitB, ...status });
      return {
        id,
        again: async (same) => setStatusFor(await as(directorA), same, { employeeId: annaEmployee, unitId: unitA, ...status }),
      };
    },
  },
  {
    // Step 6, part 2 (T-33): anna's status on hotel A's reception phone after her PIN (each call types it again).
    route: 'kiosk/status/[id]',
    table: 'presence_status_entries',
    make: async (id) => atPhone(unitA, id),
    foreign: async () => {
      const id = newId();
      await atPhone(unitB, id);
      return { id, again: async (same) => atPhone(unitA, same) };
    },
  },
  {
    // Step 6, part 4 (T-26): hotel A's phone sends a batch of the syncer's offline session, each round a later one.
    // Another hotel's batch id answers "not found".
    route: 'kiosk/sync/[id]',
    table: 'kiosk_sync_batches',
    make: async (id, n) => offlineBatch(unitA, id, n),
    foreign: async () => {
      const id = newId();
      await offlineBatch(unitB, id, 0);
      return { id, again: async (same) => offlineBatch(unitA, same, 0) };
    },
  },
  {
    // Step 6, part 4 (T-44): a hotel's own day in hotel A, each round another date. Hotel B's day answers "not found".
    route: 'admin/time/holidays/[id]',
    table: 'public_holidays',
    make: async (id, n) =>
      addHotelHoliday(await as(directorA), id, {
        unitId: unitA,
        date: `2031-02-${String(10 + n).padStart(2, '0')}`,
        name: `Probe ${n}`,
        halfDay: false,
      }),
    foreign: async () => {
      const id = newId();
      await addHotelHoliday(await as(directorB), id, { unitId: unitB, date: '2031-03-02', name: 'Fremd', halfDay: false });
      return {
        id,
        again: async (same) =>
          addHotelHoliday(await as(directorA), same, { unitId: unitA, date: '2031-03-03', name: 'Fremd', halfDay: false }),
      };
    },
  },
  {
    // Step 4 (LC-2): an apartment of hotel A, its number new in every round.
    route: 'admin/locations/[id]',
    table: 'locations',
    make: async (id, n) =>
      createLocation(await as(directorA), id, { unitId: unitA, kind: 'APARTMENT', number: `${tag}-${n}`.slice(0, 20) }),
    foreign: async () => {
      const id = newId();
      await createLocation(await as(directorB), id, { unitId: unitB, kind: 'APARTMENT', number: `F-${tag}` });
      return {
        id,
        again: async (same) => createLocation(await as(directorA), same, { unitId: unitA, kind: 'APARTMENT', number: `G-${tag}` }),
      };
    },
  },
  {
    // Step 3, part 3 (RE-1): each round its own principal, one fixed substitute per person and hotel.
    route: 'admin/fixed-substitutes/[id]',
    table: 'fixed_substitutes',
    make: async (id, n) =>
      setFixedSubstitute(await as(directorA), id, {
        employeeId: principals[n] ?? '',
        substituteUserId: anna,
        validFrom: berlinDate(new Date()),
        coversTasksAndApprovals: true,
      }),
  },
  {
    // RE-2: each round its own principal, one representation at a time.
    route: 'admin/representations/[id]',
    table: 'representations',
    make: async (id, n) =>
      startRepresentation(await as(directorA), id, {
        employeeId: principals[n] ?? '',
        substituteUserId: anna,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
  },
  {
    // Step 3, part 2 (PF-4): a document of one's own personnel file.
    route: 'documents/[id]',
    table: 'personnel_documents',
    make: async (id) => createOwnDocument(await as(anna), id, { documentTypeId: await ownDocument() }),
    foreign: async () => {
      const id = newId();
      await createOwnDocument(await as(berta), id, { documentTypeId: await ownDocument() });
      return { id, again: async (same) => createOwnDocument(await as(anna), same, { documentTypeId: await ownDocument() }) };
    },
  },
  {
    route: 'account/employee/bank/[id]',
    table: 'employee_bank_accounts',
    make: async (id, n) => changeOwnBank(await as(anna), id, ownBank(n)),
    foreign: async () => {
      const id = newId();
      await changeOwnBank(await as(berta), id, ownBank(0));
      return { id, again: async (same) => changeOwnBank(await as(anna), same, ownBank(1)) };
    },
  },
  {
    route: 'admin/department-heads/[id]',
    table: 'department_heads',
    // Each round its own department: one head per department at a time.
    make: async (id, n) =>
      setDepartmentHead(await as(directorA), id, {
        unitDepartmentId: headDepartments[n] ?? '',
        employeeId: annaEmployee,
        effectiveFrom: berlinDate(new Date()),
      }),
    foreign: async () => {
      const id = newId();
      await setDepartmentHead(await as(directorB), id, {
        unitDepartmentId: departmentB,
        employeeId: bertaEmployee,
        effectiveFrom: berlinDate(new Date()),
      });
      return {
        id,
        again: async (same) =>
          setDepartmentHead(await as(directorA), same, {
            unitDepartmentId: departmentA,
            employeeId: annaEmployee,
            effectiveFrom: berlinDate(new Date()),
          }),
      };
    },
  },
  {
    route: 'account/data-requests/[id]',
    table: 'data_access_requests',
    // Each round its own person: one open request per person.
    make: async (id, n) => requestMyData(await as(requesters[n] ?? anna), id),
    foreign: async () => {
      const id = newId();
      await requestMyData(await as(berta), id);
      return { id, again: async (same) => requestMyData(await as(anna), same) };
    },
  },
  {
    route: 'admin/departments/[id]',
    table: 'departments',
    make: async (id, n) =>
      createDepartment(await as(admin), id, { code: `Q${tag}${n}`.toUpperCase().slice(0, 10), name: `Abteilung ${tag} ${n}` }),
  },
  {
    route: 'admin/employees/[id]',
    table: 'employees',
    make: async (id, n) =>
      createEmployee(await as(directorA), id, {
        employeeNumber: `SI-${tag}-${n}`,
        firstName: 'Ida',
        lastName: `Probe ${n}`,
        email: `ida-${tag}-${n}@example.test`,
        phone: '+49 331 555 0100',
        entryDate: dayFromToday(-30),
        unitId: unitA,
        unitDepartmentId: departmentA,
        functionValueId: functionId,
      }),
  },
  {
    route: 'admin/roles/[id]',
    table: 'roles',
    make: async (id, n) =>
      createRole(await as(admin), id, {
        name: `Prüfung ${tag} ${n}`,
        basedOnRoleId: roles.get('AST') ?? '',
        permissionKeys: ['technology.ticket_view'],
      }),
  },
  {
    route: 'admin/support-grants/[id]',
    table: 'support_access_grants',
    // One access at a time per support account: every round has its own account.
    make: async (id, n) => {
      const account = supportAccounts[n] ?? support;
      return grantSupportAccess(await as(admin), fresh, id, {
        supportUserId: account,
        unitId: unitA,
        areas: ['roster-time'],
        endsAt: new Date(Date.now() + 2 * 3_600_000),
        reason: 'Probe',
      });
    },
  },
  {
    route: 'admin/units/[id]',
    table: 'units',
    make: async (id, n) =>
      createHotel(await as(admin), id, { code: hotelCodes[n] ?? 'YZZ', name: `Probehaus ${tag} ${n}`, shortName: `Probe ${n}` }),
  },
  {
    route: 'admin/users/[id]',
    table: 'users',
    make: async (id, n) =>
      createAccount(await as(admin), fresh, id, {
        kind: 'INTERNAL' as const,
        email: `konto-${tag}-${n}@example.test`,
        firstName: 'Kai',
        lastName: `Probe ${n}`,
        assignments: [{ id: newId(), roleId: roles.get('EMP') ?? '', scopeType: 'UNIT' as const, scopeUnitId: unitA }],
      } as never),
  },
  {
    route: 'comments/[id]',
    table: 'comments',
    make: async (id, n) => writeComment(await as(anna), id, { record: { type: 'Task', id: taskA }, body: `Kommentar ${n}` }),
    foreign: async () => {
      const id = newId();
      await writeComment(await as(directorB), id, { record: { type: 'Task', id: taskB }, body: 'Im anderen Hotel' });
      return { id, again: async (same) => writeComment(await as(anna), same, { record: { type: 'Task', id: taskA }, body: 'x' }) };
    },
  },
  {
    route: 'exports/[id]',
    table: 'export_jobs',
    // Each round its own person: one export of a person at a time (EX-1).
    make: async (id, n) => requestExport(await as(exporters[n] ?? directorA), id, { kind: 'audit', format: 'CSV', filters: {} }),
    foreign: async () => {
      const id = newId();
      await requestExport(await as(directorB), id, { kind: 'audit', format: 'CSV', filters: {} });
      return { id, again: async (same) => requestExport(await as(foreignExporter), same, { kind: 'audit', format: 'CSV', filters: {} }) };
    },
  },
  {
    route: 'imports/[id]',
    table: 'import_jobs',
    make: async (id, n) =>
      startImport(await as(admin), id, {
        type: 'list-values',
        options: { listKey: 'employee-function' },
        sourceNote: `Probe ${n}`,
        fileName: 'werte.csv',
        bytes: Buffer.from(`label;label_en;synonyms\nProbewert ${tag} ${n};;\n`),
      }),
  },
  {
    route: 'legal-holds/[id]',
    table: 'legal_holds',
    make: async (id) =>
      setHold(await as(admin), id, {
        unitId: unitA,
        categories: ['tasks'],
        periodFrom: '2025-01-01',
        periodTo: '2025-12-31',
        reason: 'Probe',
        until: null,
      }),
  },
  {
    route: 'master-values/[id]',
    table: 'master_values',
    make: async (id, n) => createMasterValue(await as(admin), id, { listKey: 'employee-function', label: `Probefunktion ${tag} ${n}` }),
  },
  {
    route: 'problem-reports/[id]',
    table: 'problem_reports',
    make: async (id, n) =>
      reportProblem(
        await as(anna),
        id,
        { area: 'Home', page: '/', occurredAt: new Date().toISOString(), description: `Etwas stimmt nicht, Runde ${n}.` },
        unitA,
      ),
    foreign: async () => {
      const id = newId();
      await reportProblem(
        await as(berta),
        id,
        { area: 'Home', page: '/', occurredAt: new Date().toISOString(), description: 'Im anderen Hotel gemeldet.' },
        unitB,
      );
      return {
        id,
        again: async (same) =>
          reportProblem(
            await as(anna),
            same,
            { area: 'Home', page: '/', occurredAt: new Date().toISOString(), description: 'Noch eine Meldung.' },
            unitA,
          ),
      };
    },
  },
  {
    route: 'processors/[id]',
    table: 'processors',
    make: async (id, n) =>
      saveProcessor(await as(admin), id, { name: `Dienst ${tag} ${n}`, kind: 'other', purpose: 'Probe', dataCategories: 'Namen' }),
  },
  {
    route: 'saved-views/[id]',
    table: 'saved_views',
    make: async (id, n) => saveView(await as(directorA), id, { listKey: 'employees', name: `Ansicht ${tag} ${n}`, settings: {} }),
    foreign: async () => {
      const id = newId();
      await saveView(await as(directorB), id, { listKey: 'employees', name: `Fremd ${tag}`, settings: {} });
      return {
        id,
        again: async (same) => saveView(await as(directorA), same, { listKey: 'employees', name: `Eigen ${tag}`, settings: {} }),
      };
    },
  },
  {
    route: 'system/restore-tests/[id]',
    table: 'restore_tests',
    make: async (id) =>
      recordRestoreTest(await as(admin), id, { performedOn: berlinDate(new Date()), backupRunId: backupRun, result: 'PASSED' }),
  },
  {
    route: 'task-series/[id]',
    table: 'task_series',
    make: async (id, n) =>
      createSeries(await as(directorA), id, {
        unitId: unitA,
        title: `Serie ${n}`,
        assigneeUserId: anna,
        rule: { every: 3, unit: 'DAY' },
        startsOn: dayFromToday(1),
      } as never),
    foreign: async () => {
      const id = newId();
      const input = (unitId: string, assigneeUserId: string) =>
        ({ unitId, title: 'Serie', assigneeUserId, rule: { every: 3, unit: 'DAY' }, startsOn: dayFromToday(1) }) as never;
      await createSeries(await as(directorB), id, input(unitB, berta));
      return { id, again: async (same) => createSeries(await as(directorA), same, input(unitA, anna)) };
    },
  },
  {
    route: 'tasks/[id]',
    table: 'tasks',
    make: async (id, n) =>
      createTask(await as(directorA), id, { unitId: unitA, title: `Aufgabe ${n}`, assigneeUserId: anna, dueOn: dayFromToday(1) }),
    foreign: async () => {
      const id = newId();
      await createTask(await as(directorB), id, {
        unitId: unitB,
        title: 'Im anderen Hotel',
        assigneeUserId: berta,
        dueOn: dayFromToday(1),
      });
      return {
        id,
        again: async (same) =>
          createTask(await as(directorA), same, { unitId: unitA, title: 'x', assigneeUserId: anna, dueOn: dayFromToday(1) }),
      };
    },
  },
  {
    route: 'templates/[id]',
    table: 'templates',
    make: async (id, n) =>
      createTemplate(await as(admin), id, {
        kind: 'TASK',
        name: `Vorlage ${tag} ${n}`,
        use: 'LOCKED',
        content: { title: 'Prüfen' },
      } as never),
    foreign: async () => {
      const id = newId();
      const local = (unitId: string, name: string) => ({ kind: 'TASK', name, use: 'LOCAL', unitId, content: { title: 'Prüfen' } }) as never;
      await createTemplate(await as(directorB), id, local(unitB, `Fremd ${tag}`));
      return { id, again: async (same) => createTemplate(await as(directorA), same, local(unitA, `Eigen ${tag}`)) };
    },
  },
  {
    route: 'uploads/[id]',
    table: 'upload_sessions',
    make: async (id, n) => {
      const bytes = pdf(`${tag}-${n}`);
      return announceUpload(await as(anna), id, {
        fileName: 'probe.pdf',
        sizeBytes: bytes.length,
        sha256: sha(bytes),
        target: { recordType: 'Task', recordId: taskA },
      });
    },
    foreign: async () => {
      const id = newId();
      const announce = async (userId: string, taskId: string, seed: string) => {
        const bytes = pdf(seed);
        return announceUpload(await as(userId), id, {
          fileName: 'probe.pdf',
          sizeBytes: bytes.length,
          sha256: sha(bytes),
          target: { recordType: 'Task', recordId: taskId },
        });
      };
      await announce(berta, taskB, `${tag}-b`);
      return { id, again: async () => announce(anna, taskA, `${tag}-a`) };
    },
  },
  // Review 05, F-41: the create routes this test used to miss (it found routes by a word in their text).
  {
    route: 'account/push-subscriptions/[id]',
    table: 'push_subscriptions',
    make: async (id, n) =>
      savePushSubscription(await as(anna), annaSession, id, {
        endpoint: `https://fcm.googleapis.com/fcm/send/row-${tag}-${n}`,
        p256dh: 'p'.repeat(87),
        auth: 'a'.repeat(22),
      }),
  },
  {
    route: 'admin/employees/[id]/assignments/[aid]',
    table: 'employee_units',
    make: async (id, n) =>
      addAssignment(await as(admin), principals[n] ?? '', id, {
        unitId: unitB,
        unitDepartmentId: departmentB,
        functionValueId: functionId,
        effectiveFrom: dayFromToday(1),
      }),
  },
  {
    route: 'admin/employees/[id]/bank/[sid]',
    table: 'employee_bank_accounts',
    make: async (id, n) => changeBank(await as(admin), principals[n] ?? '', id, ownBank(n)),
  },
  {
    route: 'admin/employees/[id]/documents/[sid]',
    table: 'personnel_documents',
    make: async (id, n) =>
      createPersonnelDocument(await as(admin), principals[n] ?? '', id, { documentTypeId: await ownDocument(), visibility: 'INTERNAL' }),
  },
  {
    // Review 06, F-26: filing a certificate makes a personnel document under the page's id.
    route: 'admin/employees/[id]/certificates/[sid]',
    table: 'personnel_documents',
    make: async (id, n) => fileCertificate(await as(payrollOffice), principals[n] ?? '', id),
  },
  {
    route: 'admin/employees/[id]/salary/[sid]',
    table: 'employee_salaries',
    make: async (id, n) =>
      changeSalary(await as(admin), principals[n] ?? '', id, { effectiveFrom: dayFromToday(-30), monthlyGrossCents: 250_000 + n }),
  },
  {
    route: 'admin/employees/[id]/terms/[sid]',
    table: 'employee_terms',
    make: async (id, n) =>
      changeTerms(await as(admin), principals[n] ?? '', id, {
        effectiveFrom: dayFromToday(-30),
        workingTimeModelId: modelA,
        jobTicket: false,
        jobBike: false,
      }),
  },
  {
    route: 'admin/locations/[id]/notes/[noteId]',
    table: 'location_notes',
    make: async (id, n) => addLocationNote(await as(directorA), locationA, id, { body: `Notiz ${n}`, pinned: false }),
  },
  {
    route: 'admin/users/[id]/data-exports/[eid]',
    table: 'export_jobs',
    // Each round its own asker: one export of a person at a time (EX-1).
    make: async (id, n) =>
      requestPersonExport(await as(personExporters[n] ?? admin), anna, id, {
        parts: ['account'],
        tableFormat: 'CSV',
        reason: `Runde ${n}`,
      }),
  },
  {
    route: 'admin/users/[id]/data-requests/[rid]',
    table: 'data_access_requests',
    // Each round its own person: one open request per person.
    make: async (id, n) =>
      enterDataRequest(await as(admin), dataSubjects[n] ?? '', id, { receivedOn: dayFromToday(0), reference: `Brief ${n}` }),
  },
  {
    route: 'admin/users/[id]/overrides/[oid]',
    table: 'permission_overrides',
    make: async (id, n) =>
      grantRight(await as(admin), fresh, grantees[n] ?? '', id, {
        permissionKey: 'tasks.view',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        reason: `Runde ${n}`,
      }),
  },
  {
    route: 'admin/users/[id]/role-assignments/[aid]',
    table: 'role_assignments',
    make: async (id, n) =>
      giveRole(await as(admin), fresh, roleHolders[n] ?? '', id, { roleId: roles.get('EMP') ?? '', scopeType: 'UNIT', scopeUnitId: unitA }),
  },
];

const supportAccounts: string[] = [];
const exporters: string[] = [];
const requesters: string[] = [];
/** Review 05, F-41: one person per round for the create routes that allow one record per person. */
const personExporters: string[] = [];
const dataSubjects: string[] = [];
const grantees: string[] = [];
const roleHolders: string[] = [];
let locationA: string;
/** Review 06, F-26: the payroll office of hotel A, with the payroll module live there. */
let payrollOffice: string;
let modelA: string;
let annaSession: string;
let foreignExporter: string;
/** Three letters no hotel has yet, one per round: a code is unique for ever, also across test files. */
const hotelCodes: string[] = [];

beforeAll(async () => {
  unitA = await createUnit('DSA');
  unitB = await createUnit('DSB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  anna = await createUser();
  await assignRole(anna, 'EMP', unitA);
  berta = await createUser();
  await assignRole(berta, 'EMP', unitB);
  support = await createUser({ kind: 'SUPPORT' });
  payrollOffice = await createUser({ kind: 'PAYROLL_OFFICE' });
  await assignRole(payrollOffice, 'PO', unitA);
  await system(async (tx) => {
    const goLiveId = newId();
    await tx.goLiveRecord.create({
      data: { id: goLiveId, unitId: unitA, module: 'payroll', effectiveDate: new Date(), approvedById: admin, releaseVersion: 'test' },
    });
    await tx.unitModule.create({ data: { id: newId(), unitId: unitA, module: 'payroll', stage: 'PRODUCTION', currentGoLiveId: goLiveId } });
  });
  for (let n = 0; n < ROUNDS; n += 1) {
    supportAccounts.push(await createUser({ kind: 'SUPPORT' }));
    const exporter = await createUser();
    await assignRole(exporter, 'LA', unitA);
    exporters.push(exporter);
    const requester = await createUser();
    await assignRole(requester, 'EMP', unitA);
    requesters.push(requester);
  }
  for (let n = 0; n < ROUNDS; n += 1) {
    const exporter = await createUser();
    await assignRole(exporter, 'SA');
    personExporters.push(exporter);
    dataSubjects.push(await createUser());
    const grantee = await createUser();
    await assignRole(grantee, 'EMP', unitA);
    grantees.push(grantee);
    roleHolders.push(await createUser());
  }
  foreignExporter = await createUser();
  await assignRole(foreignExporter, 'LA', unitA);
  for (const role of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roles.set(role.key, role.id);
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  const department = await createDepartment(await as(admin), newId(), {
    code: `S${tag}`.toUpperCase().slice(0, 10),
    name: `Front Office ${tag}`,
  });
  departmentA = (await setUnitDepartment(await as(directorA), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  departmentB = (await setUnitDepartment(await as(directorB), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  for (let n = 0; n < ROUNDS; n += 1) {
    const extra = await createDepartment(await as(admin), newId(), {
      code: `H${tag}${n}`.toUpperCase().slice(0, 10),
      name: `Leitung ${tag} ${n}`,
    });
    headDepartments.push((await setUnitDepartment(await as(directorA), unitA, extra.id, true)).inUnit?.unitDepartmentId as string);
  }
  const employeeOf = async (director: string, userId: string, unitId: string, unitDepartmentId: string, n: string) => {
    const made = await createEmployee(await as(director), newId(), {
      employeeNumber: `SH-${tag}-${n}`,
      firstName: 'Hanna',
      lastName: `Probe ${n}`,
      email: `hanna-${tag}-${n}@example.test`,
      phone: '+49 331 555 0101',
      entryDate: dayFromToday(-30),
      unitId,
      unitDepartmentId,
      functionValueId: functionId,
    });
    await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: made.id } }));
    return made.id;
  };
  annaEmployee = await employeeOf(directorA, anna, unitA, departmentA, 'a');
  for (let n = 0; n < ROUNDS; n += 1) {
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    principals.push(await employeeOf(directorA, account, unitA, departmentA, `p${n}`));
  }
  bertaEmployee = await employeeOf(directorB, berta, unitB, departmentB, 'b');
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], admin);
  // Step 6, part 2: anna and berta in service at their hotel's reception phone, for the statuses.
  for (const [unitId, director, employeeId] of [
    [unitA, directorA, annaEmployee],
    [unitB, directorB, bertaEmployee],
  ] as const) {
    const deviceId = newId();
    await registerKioskDevice(await as(director), deviceId, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
    const { pin } = await assignPin(await as(admin), employeeId);
    phones.set(unitId, { deviceId, pin });
    const kiosk = { deviceId, unitId, now: new Date() };
    await clock(kiosk, newId(), { ticket: (await identify(kiosk, pin)).ticket, action: 'WORK_START' });
  }
  {
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    const employeeId = await employeeOf(directorA, account, unitA, departmentA, 's');
    await assignPin(await as(admin), employeeId);
    const pin = await system((tx) => tx.kioskPin.findFirstOrThrow({ where: { employeeId, revokedAt: null } }));
    syncer = { employeeId, pinId: pin.id };
  }
  besprechung = (
    await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'presence-status', code: 'besprechung', unitId: null } }))
  ).id;
  // Review 08, F-11: a draft shift in each hotel's copy source week.
  await saveShift(await as(directorA), newId(), shiftFor(unitA, annaEmployee, plusDays(copySource, 1)));
  await saveShift(await as(directorB), newId(), shiftFor(unitB, bertaEmployee, plusDays(copySource, 1)));
  // Step 5, part 3: a week with a draft in each hotel, for the comments of department heads.
  await saveShift(await as(directorA), newId(), {
    unitId: unitA,
    employeeId: annaEmployee,
    shiftDate: commentMonday,
    startTime: '08:00',
    endTime: '16:00',
    endsNextDay: false,
  });
  await saveShift(await as(directorB), newId(), {
    unitId: unitB,
    employeeId: bertaEmployee,
    shiftDate: commentMonday,
    startTime: '08:00',
    endTime: '16:00',
    endsNextDay: false,
  });
  locationA = (await createLocation(await as(directorA), newId(), { unitId: unitA, kind: 'APARTMENT', number: `SI-${tag}` })).id;
  modelA = (await createMasterValue(await as(admin), newId(), { listKey: 'working-time-model', label: `Modell ${tag}` })).id;
  await setWorkingTimeModelValues(await as(admin), modelA, {
    weeklyMinutes: 2400,
    workdaysPerWeek: 5,
    defaultAnnualLeaveDays: 26,
    version: 0,
  });
  annaSession = (
    await authTx((tx) =>
      startSession(tx, { user: { id: anna, kind: 'INTERNAL' }, method: 'PASSWORD', client: { ip: '127.0.0.1', userAgent: 'test' } }),
    )
  ).sessionId;
  taskA = (
    await createTask(await as(directorA), newId(), { unitId: unitA, title: 'Für Kommentare', assigneeUserId: anna, dueOn: dayFromToday(1) })
  ).id;
  taskB = (
    await createTask(await as(directorB), newId(), {
      unitId: unitB,
      title: 'Für Kommentare',
      assigneeUserId: berta,
      dueOn: dayFromToday(1),
    })
  ).id;
  backupRun = (
    await recordBackupRun({
      kind: 'FILES',
      state: 'SUCCEEDED',
      startedAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
      finishedAt: new Date(Date.now() - 400 * 86_400_000 + 60_000).toISOString(),
    })
  ).id;
  const taken = new Set((await ownerQuery<{ code: string }>(pool, 'SELECT code FROM units')).map((row) => row.code));
  // "O" starts no other test's hotel code.
  for (let n = 0; n < 26 * 26 && hotelCodes.length < ROUNDS; n += 1) {
    const code = `O${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`;
    if (!taken.has(code)) hotelCodes.push(code);
  }
  if (hotelCodes.length < ROUNDS) throw new Error('no free hotel code left: reset the test database (pnpm check does)');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

/**
 * Review 05, F-41: every route whose PUT takes an id as its last part of the address (review 08, F-11: or whose POST
 * takes a new one) makes a record under
 * that id, except the updates named here (a setting, a type's rules, switching a department on, a value
 * by its key); the test no longer finds routes by a word in their text.
 */
const NOT_CREATE: Record<string, string> = {
  'admin/document-types/[id]': "a document type's rules",
  'admin/employees/[id]/onboarding/items/[key]': 'an onboarding item marked by its key',
  'admin/group-structure/group-managers/[id]': "a person's set of hotels",
  'admin/group-structure/hotel-directors/[id]': "a hotel's director",
  'admin/field-rules/[key]': "a field's replacement text by its key",
  'admin/settings/[key]': 'a setting by its key',
  'admin/units/[id]/departments/[did]': 'a department switched on or off',
  'admin/users/[id]/field-visibility/[fieldKey]': 'a field by its key',
  'admin/working-time-models/[id]': "a model's values",
  // Step 5: the times of a shift model (its master value is made through master-values/:id).
  'admin/shift-models/[id]': "a shift model's values",
  // Step 6: a reception phone's name, idle return and language (the phone is made through kiosk/devices/:id).
  'admin/kiosk-devices/[id]': "a reception phone's settings",
  // Step 6, part 4: a person's home office in a hotel, by the person (T-46).
  'admin/time/home-office/[employeeId]': "a person's home office in a hotel",
  'languages/[code]': 'a language by its code',
  'retention/periods/[category]': 'a period by its category',
};
function routesWithNewId(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) routesWithNewId(path, found);
    else if (entry.name === 'route.ts' && /\[[^/\]]+\]$/.test(dir)) {
      // A PUT under an id, or (review 08, F-11) a POST whose id is a new one (`newIdParams`).
      const text = readFileSync(path, 'utf8');
      if (text.includes('export const PUT') || (text.includes('export const POST') && text.includes('newIdParams'))) found.push(path);
    }
  }
  return found;
}

describe('X-19: an id that exists already gets a declared answer', () => {
  it('every route that creates a record under a new id is in this test', () => {
    const api = join(import.meta.dirname, '../../../apps/web/app/api/v1');
    const routes = routesWithNewId(api)
      .map((path) => path.slice(api.length + 1).replace(/\/route\.ts$/, ''))
      .filter((route) => !(route in NOT_CREATE))
      .sort();
    expect(routes.length).toBeGreaterThanOrEqual(20);
    expect(rows.map((row) => row.route).sort()).toEqual(routes);
  });

  for (const row of rows) {
    it(`${row.route}: the same request twice at the same moment is one record and no database error`, async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const id = newId();
        const answers = await Promise.all([answer(row.make(id, round)), answer(row.make(id, round))]);
        const allowed = ['ok', ...(row.alsoAllowed ?? [])];
        expect(answers.filter((value) => !allowed.includes(value))).toEqual([]);
        expect(answers).toContain('ok');
        const count = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM ${row.table} WHERE ${row.column ?? 'id'} = $1`, [
          id,
        ]);
        expect(Number(count[0]?.n)).toBe(1);
      }
    });

    if (row.held) {
      const held = row.held;
      it(`${row.route}: the same request twice, both held at the person's lock and let go together, is one record`, async () => {
        const id = newId();
        const answers: string[] = [];
        const hold = await holdThen(
          ['SELECT 1 FROM employees WHERE id = $1 FOR NO KEY UPDATE', [held.employee()]],
          () => Promise.all([answer(row.make(id, held.round)), answer(row.make(id, held.round))]).then((both) => answers.push(...both)),
          null,
          2,
        );
        expect(hold.waited, holdLine(hold)).toBe(true);
        expect(answers).toEqual(['ok', 'ok']);
        const count = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM ${row.table} WHERE ${row.column ?? 'id'} = $1`, [
          id,
        ]);
        expect(Number(count[0]?.n)).toBe(1);
      });
    }

    if (row.foreign) {
      const foreign = row.foreign;
      it(`${row.route}: the id of a record the caller cannot see answers "not found"`, async () => {
        const { id, again } = await foreign();
        expect(await answer(again(id))).toBe('NOT_FOUND');
        const count = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM ${row.table} WHERE ${row.column ?? 'id'} = $1`, [
          id,
        ]);
        expect(Number(count[0]?.n)).toBe(1);
      });
    }
  }

  it('a device registered for push twice at the same moment is one device, not "another account"', async () => {
    const { authTx, startSession } = await import('../src/modules/auth/session.service');
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await createUser();
      await assignRole(user, 'EMP', unitA);
      const { sessionId } = await authTx((tx) =>
        startSession(tx, { user: { id: user, kind: 'INTERNAL' }, method: 'PASSWORD', client: { ip: '127.0.0.1', userAgent: 'rule test' } }),
      );
      const input = { endpoint: `https://fcm.googleapis.com/fcm/send/${tag}-${round}`, p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) };
      const ctx = await as(user);
      const answers = await Promise.all([
        answer(savePushSubscription(ctx, sessionId, newId(), input)),
        answer(savePushSubscription(ctx, sessionId, newId(), input)),
      ]);
      expect(answers).toEqual(['ok', 'ok']);
    }
  });
});
