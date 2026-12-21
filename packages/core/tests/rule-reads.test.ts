// Rule X-18 (review 04, decision 7): a read is cut by the hotels where the reader holds the right, never by
// the database scope alone. The scope says "holds any role in this hotel"; this test's reader directs hotel
// A and is only an employee in hotel B. For every record type of the register, a record is made in both
// hotels with a word nobody else uses; every read of the type is asked as that reader: B's word never
// comes back, A's does (so nothing is cut too far). A record type without a row in the table below fails
// the first test, so a new module cannot leave itself out. This pattern was found by three reviews in a
// row (review 02 F-01, review 03 F-03, review 04 F-14).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addHotelHoliday,
  announceUpload,
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  colleaguesOf,
  createDepartment,
  createEmployee,
  createMasterValue,
  createSeries,
  createTask,
  createTemplate,
  disconnectDb,
  fileDetail,
  getAccount,
  getEmployee,
  getMasterValue,
  getSeries,
  getTask,
  getTemplate,
  getUnit,
  grantRight,
  groupStructure,
  hotelHolidays,
  identify,
  correctionDetail,
  correctionsOf,
  departmentCorrections,
  liveBoardOf,
  myRecords,
  recordDay,
  recordsCsv,
  recordsOf,
  listAccounts,
  listEmployees,
  listInterfaces,
  listKioskDevices,
  listPinStates,
  listMasterValues,
  listArchive,
  listTasks,
  listTemplates,
  listUnits,
  listViews,
  newId,
  createPersonnelDocument,
  createLocation,
  getLocation,
  listLocations,
  publishWeeks,
  rosterAcknowledgments,
  rosterWeek,
  saveShift,
  personnelDocument,
  personnelFile,
  recordComments,
  recordFiles,
  recordHistoryPage,
  registerKioskDevice,
  RECORD_TYPE_NAMES,
  saveView,
  search,
  setStatusFor,
  setUnitDepartment,
  uploadContent,
  writeComment,
  type AuthContext,
  type RecordType,
  updateFile,
  updateUnit,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { indexSearch, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const tag = Date.now().toString(36).slice(-5);
let counter = 0;
/** A word that occurs in one record only. */
const word = (hotel: 'A' | 'B') => `Zq${hotel}${tag}x${(counter += 1)}`;

interface Hotel {
  id: string;
  director: string;
  employee: string;
  unitDepartmentId: string;
}
let a: Hotel;
let b: Hotel;
let admin: string;
/** Directs hotel A (and may view accounts there), and is an employee in hotel B. */
let reader: string;
let functionId: string;

type Read = { name: string; run: (ctx: AuthContext) => Promise<unknown>; control?: boolean };
interface Made {
  word: string;
  reads: Read[];
}

/** What a read gives this reader, as text; a refusal gives nothing. */
async function textOf(read: Read): Promise<string> {
  try {
    return JSON.stringify(await read.run(await as(reader)));
  } catch (error) {
    if (error instanceof AppError) return '';
    throw error;
  }
}

// Review 06, F-24: the history is also read in the reader's own hotel (it used to be left out of that check).
const history = (type: string, id: string, control = true): Read => ({
  name: `history of ${type}`,
  run: (ctx) => recordHistoryPage(ctx, type, id),
  control,
});

/** Per record type: a record in one hotel and the reads that could show it; or why the type has no such read. */
const table: Record<RecordType, { make: (hotel: Hotel, name: 'A' | 'B') => Promise<Made> } | { none: string }> = {
  Task: {
    make: async (hotel, name) => {
      const marker = word(name);
      const task = await createTask(await as(hotel.director), newId(), {
        unitId: hotel.id,
        title: marker,
        assigneeUserId: hotel.employee,
        dueOn: dayFromToday(0),
      });
      await indexSearch();
      return {
        word: marker,
        reads: [
          { name: 'listTasks', run: (ctx) => listTasks(ctx, { scope: 'all', limit: 100 }) },
          { name: 'listTasks (hotel named)', run: (ctx) => listTasks(ctx, { scope: 'all', unitId: hotel.id, limit: 100 }) },
          { name: 'getTask', run: (ctx) => getTask(ctx, task.id) },
          { name: 'search', run: async (ctx) => (await search(ctx, { q: marker })).items },
          history('Task', task.id),
        ],
      };
    },
  },
  TaskSeries: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = newId();
      await createSeries(await as(hotel.director), id, {
        unitId: hotel.id,
        title: marker,
        assigneeUserId: hotel.employee,
        rule: { every: 3, unit: 'DAY' },
        startsOn: dayFromToday(1),
      } as never);
      return { word: marker, reads: [{ name: 'getSeries', run: (ctx) => getSeries(ctx, id) }, history('TaskSeries', id)] };
    },
  },
  Comment: {
    make: async (hotel, name) => {
      const marker = word(name);
      const task = await createTask(await as(hotel.director), newId(), {
        unitId: hotel.id,
        title: 'Mit Kommentar',
        assigneeUserId: hotel.employee,
        dueOn: dayFromToday(2),
      });
      await writeComment(await as(hotel.employee), newId(), { record: { type: 'Task', id: task.id }, body: marker });
      return { word: marker, reads: [{ name: 'recordComments', run: (ctx) => recordComments(ctx, 'Task', task.id) }] };
    },
  },
  File: {
    make: async (hotel, name) => {
      const marker = word(name);
      const task = await createTask(await as(hotel.director), newId(), {
        unitId: hotel.id,
        title: 'Mit Datei',
        assigneeUserId: hotel.employee,
        dueOn: dayFromToday(2),
      });
      const bytes = Buffer.from(`%PDF-1.7\n% ${marker}\n%%EOF\n`);
      const ctx = await as(hotel.employee);
      const uploadId = newId();
      await announceUpload(ctx, uploadId, {
        fileName: `${marker}.pdf`,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        target: { recordType: 'Task', recordId: task.id },
        onDuplicate: 'new',
      });
      const tile = await uploadContent(ctx, uploadId, bytes);
      // Review 07, F-21: an upload writes its history to the record the file is on (LINK), not to the file; a
      // new title is the file's own entry, so the file's history has something to show.
      const version = (await system((tx) => tx.file.findUniqueOrThrow({ where: { id: tile.id }, select: { version: true } }))).version;
      await updateFile(ctx, tile.id, { version, title: `${marker} neu` });
      return {
        word: marker,
        reads: [
          { name: 'recordFiles', run: (reading) => recordFiles(reading, 'Task', task.id) },
          { name: 'fileDetail', run: (reading) => fileDetail(reading, tile.id) },
          history('File', tile.id),
        ],
      };
    },
  },
  Template: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = newId();
      await createTemplate(await as(hotel.director), id, {
        kind: 'TASK',
        name: marker,
        use: 'LOCAL',
        unitId: hotel.id,
        content: { title: 'Prüfen' },
      } as never);
      return {
        word: marker,
        reads: [
          { name: 'listTemplates', run: (ctx) => listTemplates(ctx, { q: marker, limit: 100 }) },
          { name: 'listTemplates (hotel named)', run: (ctx) => listTemplates(ctx, { unit: hotel.id, q: marker, limit: 100 }) },
          { name: 'getTemplate', run: (ctx) => getTemplate(ctx, id) },
          history('Template', id),
        ],
      };
    },
  },
  MasterValue: {
    make: async (hotel, name) => {
      const marker = word(name);
      const central = await createMasterValue(await as(admin), newId(), {
        listKey: 'employee-function',
        label: `Zentral ${tag} ${(counter += 1)}`,
      });
      const id = newId();
      await createMasterValue(await as(hotel.director), id, {
        listKey: 'employee-function',
        label: marker,
        unitId: hotel.id,
        centralMappingId: central.id,
      });
      return {
        word: marker,
        reads: [
          { name: 'listMasterValues', run: (ctx) => listMasterValues(ctx, 'employee-function', { q: marker, limit: 100 }) },
          // The central value names the hotels' values that are mapped to it.
          { name: 'getMasterValue (the central value)', run: (ctx) => getMasterValue(ctx, central.id) },
          { name: 'getMasterValue', run: (ctx) => getMasterValue(ctx, id) },
          history('MasterValue', id),
        ],
      };
    },
  },
  Employee: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = newId();
      await createEmployee(await as(hotel.director), id, {
        employeeNumber: `RR-${tag}-${(counter += 1)}`,
        firstName: 'Ria',
        lastName: marker,
        email: `${marker.toLowerCase()}@example.test`,
        phone: '+49 331 555 0101',
        entryDate: dayFromToday(-30),
        unitId: hotel.id,
        unitDepartmentId: hotel.unitDepartmentId,
        functionValueId: functionId,
      });
      await indexSearch();
      return {
        word: marker,
        reads: [
          { name: 'listEmployees', run: (ctx) => listEmployees(ctx, { q: marker, limit: 100 }) },
          { name: 'getEmployee', run: (ctx) => getEmployee(ctx, id) },
          // Build step 6 (ADM-18's PIN card): the hotel's people with their PIN state.
          { name: 'listPinStates', run: (ctx) => listPinStates(ctx, hotel.id) },
          { name: 'search', run: async (ctx) => (await search(ctx, { q: marker })).items },
          history('Employee', id),
        ],
      };
    },
  },
  // Step 3, part 2: a document of a personnel file, with a file named by the word.
  PersonnelDocument: {
    make: async (hotel, name) => {
      const marker = word(name);
      const employeeId = newId();
      await createEmployee(await as(hotel.director), employeeId, {
        employeeNumber: `RP-${tag}-${(counter += 1)}`,
        firstName: 'Pia',
        lastName: 'Akte',
        email: `pia-${marker.toLowerCase()}@example.test`,
        phone: '+49 331 555 0103',
        entryDate: dayFromToday(-30),
        unitId: hotel.id,
        unitDepartmentId: hotel.unitDepartmentId,
        functionValueId: functionId,
      });
      const type = await system((tx) =>
        tx.masterValue.findFirstOrThrow({ where: { listKey: 'document-type', code: 'arbeitsvertrag' }, select: { id: true } }),
      );
      const id = newId();
      const ctx = await as(hotel.director);
      await createPersonnelDocument(ctx, employeeId, id, { documentTypeId: type.id, visibility: 'EMPLOYEE_VISIBLE' });
      const bytes = Buffer.from(`%PDF-1.7\n% ${marker}\n%%EOF\n`);
      const uploadId = newId();
      await announceUpload(ctx, uploadId, {
        fileName: `${marker}.pdf`,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        target: { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' },
        documentTypeId: type.id,
        onDuplicate: 'new',
      });
      const tile = await uploadContent(ctx, uploadId, bytes);
      return {
        word: marker,
        reads: [
          { name: 'personnelFile', run: (reading) => personnelFile(reading, employeeId) },
          { name: 'personnelDocument', run: (reading) => personnelDocument(reading, id) },
          { name: 'fileDetail', run: (reading) => fileDetail(reading, tile.id) },
          history('PersonnelDocument', id),
        ],
      };
    },
  },
  User: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = await createUser();
      await system((tx) => tx.user.update({ where: { id }, data: { firstName: 'Uwe', lastName: marker, displayName: `Uwe ${marker}` } }));
      await assignRole(id, 'EMP', hotel.id);
      // Review 07, F-21: the account's history needs an entry to find. Its own changes are written without a
      // hotel (an account belongs to none; only group-level readers see them); a right given in the hotel is
      // written under the hotel, and its reason carries the word.
      await grantRight(await as(admin), { stepUpAt: new Date() }, id, newId(), {
        permissionKey: 'tasks.view',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: hotel.id,
        reason: `Grund ${marker}`,
      });
      await indexSearch();
      return {
        word: marker,
        reads: [
          { name: 'listAccounts', run: (ctx) => listAccounts(ctx, { q: marker }) },
          { name: 'getAccount', run: (ctx) => getAccount(ctx, id) },
          // The fixture writes the name straight into the table, so the search index does not know it: no control.
          { name: 'search', run: async (ctx) => (await search(ctx, { q: marker })).items, control: false },
          // The reader may view accounts in A (the right given below), so the history shows there, not in B.
          history('User', id),
        ],
      };
    },
  },
  Unit: {
    make: async (hotel, name) => {
      // The hotel itself: its name is the word.
      const marker = word(name);
      // Review 07, F-21: renamed through the hotel's page, which writes its history.
      const version = (await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: hotel.id }, select: { version: true } }))).version;
      await updateUnit(await as(admin), hotel.id, { version, name: marker });
      await system((tx) => tx.unit.update({ where: { id: hotel.id }, data: { shortName: marker } }));
      clearGrantCache();
      return {
        word: marker,
        reads: [
          { name: 'listUnits', run: (ctx) => listUnits(ctx) },
          { name: 'getUnit', run: (ctx) => getUnit(ctx, hotel.id) },
          { name: 'groupStructure', run: (ctx) => groupStructure(ctx) },
          history('Unit', hotel.id),
        ],
      };
    },
  },
  SavedView: {
    make: async (hotel, name) => {
      const marker = word(name).slice(0, 40);
      await saveView(await as(admin), newId(), {
        listKey: 'employees',
        name: marker,
        kind: 'HOTEL_DEFAULT',
        unitId: hotel.id,
        settings: {},
      });
      return {
        word: marker,
        reads: [
          { name: 'listViews', run: (ctx) => listViews(ctx, 'employees', null) },
          { name: 'listViews (hotel named)', run: (ctx) => listViews(ctx, 'employees', hotel.id) },
        ],
      };
    },
  },
  InterfaceConnection: {
    make: async (hotel, name) => {
      // A hotel's own interface, as a later module's deploy writes it.
      const marker = `probe-${word(name).toLowerCase()}`;
      await ownerQuery(
        pool,
        `INSERT INTO interface_connections (id, interface_key, unit_id, active, core) VALUES ($1, $2, $3, false, false)`,
        [newId(), marker, hotel.id],
      );
      return { word: marker, reads: [{ name: 'listInterfaces', run: (ctx) => listInterfaces(ctx) }] };
    },
  },
  // Read through the record they belong to, by that record's own check.
  ChecklistItem: { none: 'read through its task' },
  Acknowledgment: { none: 'read through its file, and by the person asked' },
  EmployeeUnit: { none: 'read through its employee (E-8)' },
  RoleAssignment: { none: 'read through its account' },
  PermissionOverride: { none: 'read through its account' },
  UnitModule: { none: 'read through its hotel' },
  GoLiveRecord: { none: 'read through its hotel' },
  ModuleParallelRun: { none: 'read through its hotel' },
  UnitDepartment: { none: 'read through its hotel and the central list of departments' },
  // A person's own records.
  ExportJob: { none: "a person's own; no hotel decides" },
  DataAccessRequest: { none: "a person's own, and who makes person exports (group right)" },
  ProblemReport: { none: "a person's own, and system administration (group right)" },
  // Records of the group: read with a group right, in no hotel.
  Role: { none: 'of the group' },
  SupportAccessGrant: { none: 'of the group (admin.support_access_manage)' },
  Setting: { none: 'of the group' },
  Department: { none: 'the central list; a name is no hotel’s' },
  ApprovalRequest: {
    none: 'My Approvals: a group source is decided with a group right; a hotel source (the time correction) through its own rule in its hotel, with the department, the person and the module stage (`decidable`, `time-approvals.test.ts`, probe P11-20); no reader of two hotels yet',
  },
  LegalHold: { none: 'of the group (admin.retention_manage)' },
  RetentionCandidate: { none: 'of the group (admin.retention_manage)' },
  ImportJob: { none: 'of the group until a hotel imports (build step 3)' },
  ErrorGroup: { none: 'of the group (admin.system_status_view)' },
  Processor: { none: 'of the group (admin.processors_manage)' },
  BackupRun: { none: 'of the group (admin.system_status_view)' },
  RestoreTest: { none: 'of the group (admin.system_status_view)' },
  // Step 3, part 3: read through the employee's record (E-1) in the person's home hotel, never by a list.
  FixedSubstitute: { none: "read through the employee's record (E-1)" },
  Representation: { none: "read through the employee's record (E-1); the substitute's own list is theirs" },
  ReturnSummary: { none: "a person's own (row-level security)" },
  // Step 4: a hotel's apartments and areas, and their notes (read through the location).
  Location: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = newId();
      await createLocation(await as(hotel.director), id, { unitId: hotel.id, kind: 'APARTMENT', number: marker.slice(-12), name: marker });
      return {
        word: marker,
        reads: [
          { name: 'listLocations', run: (reading) => listLocations(reading, { unitId: hotel.id }) },
          { name: 'getLocation', run: (reading) => getLocation(reading, id) },
          // The picker (LC-7) is meant for everyone who works in the hotel, the reader's hotel B too: not here.
          history('Location', id),
        ],
      };
    },
  },
  LocationNote: { none: 'read through its location (getLocation)' },
  // Build step 5: a week's draft is read with roster.view_draft in its hotel; the reader's employee role in B
  // gives the published week only (part 2), never the draft.
  RosterWeek: {
    make: async (hotel, name) => {
      const marker = word(name);
      const employeeId = newId();
      await createEmployee(await as(hotel.director), employeeId, {
        employeeNumber: `RW-${tag}-${(counter += 1)}`,
        firstName: 'Rosa',
        lastName: marker,
        email: `${marker.toLowerCase()}.rw@example.test`,
        phone: '+49 331 555 0102',
        entryDate: dayFromToday(-30),
        unitId: hotel.id,
        unitDepartmentId: hotel.unitDepartmentId,
        functionValueId: functionId,
      });
      const shiftDate = dayFromToday(7);
      const saved = await saveShift(await as(hotel.director), newId(), {
        unitId: hotel.id,
        employeeId,
        shiftDate,
        startTime: '08:00',
        endTime: '16:00',
        endsNextDay: false,
        internalNote: marker,
      });
      const weekId = (await system((tx) => tx.shift.findUniqueOrThrow({ where: { id: saved.shift.id }, select: { rosterWeekId: true } })))
        .rosterWeekId;
      const monday = (
        await system((tx) => tx.rosterWeek.findUniqueOrThrow({ where: { id: weekId }, select: { weekStart: true } }))
      ).weekStart
        .toISOString()
        .slice(0, 10);
      // Part 2: published too. The published week is read by the hotel's staff with names (R-2), so it is no read of
      // this table; its notes stay with the planners and the person (R-20, roster-publication.test.ts).
      const week = await system((tx) => tx.rosterWeek.findUniqueOrThrow({ where: { id: weekId }, select: { version: true } }));
      await publishWeeks(await as(hotel.director), newId(), { unitId: hotel.id, weeks: [{ weekId, version: week.version }] });
      return {
        word: marker,
        reads: [{ name: 'rosterWeek', run: (reading) => rosterWeek(reading, hotel.id, monday) }, history('RosterWeek', weekId)],
      };
    },
  },
  ShiftChange: {
    make: async (hotel, name) => {
      // The word is the person's name: who follows confirmations reads it; nobody else of another hotel.
      const marker = word(name);
      const employeeId = newId();
      await createEmployee(await as(hotel.director), employeeId, {
        employeeNumber: `SC-${tag}-${(counter += 1)}`,
        firstName: 'Sina',
        lastName: marker,
        email: `${marker.toLowerCase()}.sc@example.test`,
        phone: '+49 331 555 0103',
        entryDate: dayFromToday(-30),
        unitId: hotel.id,
        unitDepartmentId: hotel.unitDepartmentId,
        functionValueId: functionId,
      });
      const shift = { unitId: hotel.id, employeeId, shiftDate: dayFromToday(9), startTime: '08:00', endTime: '16:00', endsNextDay: false };
      const saved = await saveShift(await as(hotel.director), newId(), shift);
      const row = await system((tx) => tx.shift.findUniqueOrThrow({ where: { id: saved.shift.id }, select: { rosterWeekId: true } }));
      const publish = async () => {
        const week = await system((tx) => tx.rosterWeek.findUniqueOrThrow({ where: { id: row.rosterWeekId }, select: { version: true } }));
        await publishWeeks(await as(hotel.director), newId(), {
          unitId: hotel.id,
          weeks: [{ weekId: row.rosterWeekId, version: week.version }],
        });
      };
      await publish();
      await saveShift(await as(hotel.director), saved.shift.id, { ...shift, startTime: '09:00', version: saved.shift.version });
      await publish();
      const monday = (
        await system((tx) => tx.rosterWeek.findUniqueOrThrow({ where: { id: row.rosterWeekId }, select: { weekStart: true } }))
      ).weekStart
        .toISOString()
        .slice(0, 10);
      return {
        word: marker,
        reads: [{ name: 'rosterAcknowledgments', run: (reading) => rosterAcknowledgments(reading, hotel.id, monday) }],
      };
    },
  },
  // Build step 6, part 1: a hotel's reception phones are listed with admin.kiosk_devices_manage in that hotel (a
  // director's by profile: the reader's in hotel A only). No History panel opens a phone yet: a control-free read.
  KioskDevice: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = newId();
      await registerKioskDevice(await as(admin), id, {
        unitId: hotel.id,
        name: `Empfang ${marker}`,
        idleReturnSeconds: 20,
        displayLocale: 'de',
      });
      return {
        word: marker,
        reads: [{ name: 'listKioskDevices', run: (reading) => listKioskDevices(reading, hotel.id) }, history('KioskDevice', id, false)],
      };
    },
  },
  // Build step 6, part 4: a hotel's own holiday, read on ADM-18's card and in its history with time.settings_unit
  // (the director's by profile: the reader's in hotel A only).
  PublicHoliday: {
    make: async (hotel, name) => {
      const marker = word(name);
      const id = newId();
      const date = name === 'A' ? '2026-08-03' : '2026-08-04';
      await addHotelHoliday(await as(admin), id, { unitId: hotel.id, date, name: `Fest ${marker}`, halfDay: false });
      return {
        word: marker,
        reads: [{ name: 'hotelHolidays', run: (reading) => hotelHolidays(reading, hotel.id, 2026) }, history('PublicHoliday', id)],
      };
    },
  },
  // Build step 6, part 2: a session is read on the live board with time.live_status_details_view for the whole hotel
  // (a director's by profile: the reader's in hotel A only). Who works there sees colleagues in service by name (T-15,
  // like the published roster, R-2): that list is no read of this table. Part 3 (slice 3b): the hotel's month and the
  // day sheet with time.records_view for the whole hotel; the reader's employee role in B sees only their own month.
  TimeRecord: {
    make: async (hotel, name) => {
      const marker = word(name);
      await inService(hotel, marker);
      const done = await forgotPause(hotel, marker);
      return {
        word: marker,
        reads: [
          { name: 'liveBoardOf', run: (reading) => liveBoardOf(reading, hotel.id) },
          { name: 'recordsOf', run: (reading) => recordsOf(reading, hotel.id, done.month) },
          { name: 'recordsCsv', run: async (reading) => (await recordsCsv(reading, hotel.id, done.month)).body.toString('utf8') },
          { name: 'recordDay', run: (reading) => recordDay(reading, done.recordKey) },
          { name: 'myRecords', run: (reading) => myRecords(reading, done.month), control: false },
          history('TimeRecord', done.recordKey, false),
        ],
      };
    },
  },
  // The out-of-house note shows to who holds the details right (protected field time.status.outOfHouseNote): the
  // reader's employee role in B lists the colleague, never the note.
  PresenceStatusEntry: {
    make: async (hotel, name) => {
      const marker = word(name);
      const employeeId = await inService(hotel, `Status ${tag}`);
      await setStatusFor(await as(admin), newId(), {
        employeeId,
        unitId: hotel.id,
        kind: 'OUT_OF_HOUSE',
        note: `Arzt ${marker}`,
        visibility: 'LEADERSHIP_ONLY',
      });
      return {
        word: marker,
        reads: [
          { name: 'colleaguesOf', run: (reading) => colleaguesOf(reading, hotel.id) },
          { name: 'liveBoardOf', run: (reading) => liveBoardOf(reading, hotel.id) },
        ],
      };
    },
  },
  // A published shift is a clock reminder's record (Shift, by its key): on the live board as "Dienst ab" on its day.
  // Step 6 part 3 (slice 3b): a correction is read in the hotel's queue and on its own page with time.correction_decide
  // (a director's by profile: the reader's in hotel A only), and in a head's queue through the record's department.
  CorrectionRequest: {
    make: async (hotel, name) => {
      const marker = word(name);
      const done = await forgotPause(hotel, marker);
      const correction = await system((tx) => tx.correctionRequest.findFirstOrThrow({ where: { recordKey: done.recordKey } }));
      await indexSearch();
      return {
        word: marker,
        reads: [
          { name: 'correctionsOf', run: (reading) => correctionsOf(reading, hotel.id, done.month) },
          { name: 'departmentCorrections', run: (reading) => departmentCorrections(reading, hotel.id, done.month) },
          { name: 'correctionDetail', run: (reading) => correctionDetail(reading, correction.id) },
          { name: 'search', run: async (reading) => (await search(reading, { q: marker })).items },
          history('CorrectionRequest', correction.id, false),
        ],
      };
    },
  },
  Shift: {
    make: async (hotel, name) => {
      const marker = word(name);
      const employeeId = newId();
      await createEmployee(await as(hotel.director), employeeId, {
        employeeNumber: `SH-${tag}-${(counter += 1)}`,
        firstName: 'Silke',
        lastName: marker,
        email: `${marker.toLowerCase()}.sh@example.test`,
        phone: '+49 331 555 0105',
        entryDate: dayFromToday(-30),
        unitId: hotel.id,
        unitDepartmentId: hotel.unitDepartmentId,
        functionValueId: functionId,
      });
      const day = dayFromToday(9);
      const saved = await saveShift(await as(hotel.director), newId(), {
        unitId: hotel.id,
        employeeId,
        shiftDate: day,
        startTime: '08:00',
        endTime: '16:00',
        endsNextDay: false,
      });
      const week = await system((tx) =>
        tx.shift.findUniqueOrThrow({ where: { id: saved.shift.id }, select: { week: { select: { id: true, version: true } } } }),
      );
      await publishWeeks(await as(hotel.director), newId(), {
        unitId: hotel.id,
        weeks: [{ weekId: week.week.id, version: week.week.version }],
      });
      return {
        word: marker,
        reads: [{ name: 'liveBoardOf', run: (reading) => liveBoardOf({ ...reading, now: berlinDayTime(day, '07:00') }, hotel.id) }],
      };
    },
  },
};

/** One reception phone per hotel, for the time rows. */
const phones = new Map<string, string>();

/** A person of the hotel in service now, clocked in on the hotel's reception phone; returns the employee's id. */
async function inService(hotel: Hotel, lastName: string, offsetMs = 0): Promise<string> {
  let deviceId = phones.get(hotel.id);
  if (!deviceId) {
    deviceId = newId();
    await registerKioskDevice(await as(admin), deviceId, {
      unitId: hotel.id,
      name: 'Rezeption',
      idleReturnSeconds: 20,
      displayLocale: 'de',
    });
    phones.set(hotel.id, deviceId);
  }
  const employeeId = newId();
  await createEmployee(await as(hotel.director), employeeId, {
    employeeNumber: `TR-${tag}-${(counter += 1)}`,
    firstName: 'Tilo',
    lastName,
    email: `tr-${newId()}@example.test`,
    phone: '+49 331 555 0106',
    entryDate: dayFromToday(-30),
    unitId: hotel.id,
    unitDepartmentId: hotel.unitDepartmentId,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(await as(admin), employeeId);
  const kiosk = { deviceId, unitId: hotel.id, now: new Date(Date.now() + offsetMs) };
  const seen = await identify(kiosk, pin);
  await clock(kiosk, newId(), { ticket: seen.ticket, action: 'WORK_START' });
  return employeeId;
}

/**
 * A person of the hotel who worked earlier today and forgot to end a pause (T-11): a closed record and its automatic
 * correction (T-34). Returns the record's key and its month.
 */
async function forgotPause(hotel: Hotel, lastName: string): Promise<{ employeeId: string; recordKey: string; month: string }> {
  const employeeId = await inService(hotel, lastName, -3 * 3_600_000);
  const { pin } = await assignPin(await as(admin), employeeId);
  for (const [action, ago] of [
    ['PAUSE_START', 2],
    ['WORK_END', 1],
  ] as const) {
    const kiosk = { deviceId: phones.get(hotel.id) as string, unitId: hotel.id, now: new Date(Date.now() - ago * 3_600_000) };
    await clock(kiosk, newId(), { ticket: (await identify(kiosk, pin)).ticket, action });
  }
  const record = await system((tx) => tx.timeRecord.findFirstOrThrow({ where: { employeeId }, orderBy: { versionNo: 'desc' } }));
  return { employeeId, recordKey: record.recordKey, month: record.workDate.toISOString().slice(0, 7) };
}

async function hotel(code: string, departmentId: string): Promise<Hotel> {
  const id = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', id);
  const employee = await createUser();
  await assignRole(employee, 'EMP', id);
  const unitDepartmentId = (await setUnitDepartment(await as(director), id, departmentId, true)).inUnit?.unitDepartmentId as string;
  // Build step 5: the roster is a module of its own, switched on per hotel.
  await moduleLive(id, ['roster', 'time'], director);
  return { id, director, employee, unitDepartmentId };
}

beforeAll(async () => {
  admin = await createUser();
  await assignRole(admin, 'SA');
  const department = await createDepartment(await as(admin), newId(), {
    code: `R${tag}`.toUpperCase().slice(0, 10),
    name: `Empfang ${tag}`,
  });
  a = await hotel('DRA', department.id);
  b = await hotel('DRB', department.id);
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  reader = await createUser();
  await assignRole(reader, 'LA', a.id);
  await assignRole(reader, 'EMP', b.id);
  // What a person may reach is remembered for a moment: the admin's memory is from before the two hotels.
  clearGrantCache();
  // The one right a director does not hold by their profile: viewing accounts, given for hotel A only.
  await grantRight(await as(admin), { stepUpAt: new Date() }, reader, newId(), {
    permissionKey: 'admin.users_view',
    effect: 'GRANT',
    recordScope: 'ALL',
    scopeType: 'UNIT',
    scopeUnitId: a.id,
    reason: 'rule test',
  });
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('X-18: a read is cut by the right, not by "holds any role in the hotel"', () => {
  it('every record type of the register is in this test', () => {
    expect(Object.keys(table).sort()).toEqual([...RECORD_TYPE_NAMES].sort());
  });

  for (const [type, row] of Object.entries(table)) {
    if ('none' in row) continue;
    it(`${type}: the other hotel's records do not come back; the reader's own hotel's do`, async () => {
      const own = await row.make(a, 'A');
      const other = await row.make(b, 'B');
      for (const read of other.reads) {
        expect(await textOf(read), `${type}, ${read.name}: hotel B's record`).not.toContain(other.word);
      }
      // The same reads in the reader's own hotel: nothing is cut too far.
      for (const read of own.reads.filter((entry) => entry.control !== false)) {
        expect(await textOf(read), `${type}, ${read.name}: hotel A's record`).toContain(own.word);
      }
      // And hotel A's reads never carry hotel B's word.
      for (const read of own.reads) {
        expect(await textOf(read), `${type}, ${read.name}: hotel B's word among hotel A's`).not.toContain(other.word);
      }
    });
  }

  it("counts and archive years leave out the other hotel too, and count the reader's own (review 06, F-24)", async () => {
    const archive = async () => listArchive(await as(reader), { limit: 50 });
    const before = await archive();
    // A closed task in each hotel, closed in a year nobody else's tasks were closed in.
    const close = async (hotel: Hotel, year: number) => {
      const task = await createTask(await as(hotel.director), newId(), {
        unitId: hotel.id,
        title: `Archiv ${word(hotel === a ? 'A' : 'B')}`,
        assigneeUserId: hotel.director,
        dueOn: dayFromToday(2),
      });
      await system((tx) =>
        tx.task.update({
          where: { id: task.id },
          data: { status: 'COMPLETED', completedAt: new Date(Date.UTC(year, 5, 15)), archivedAt: new Date(Date.UTC(year, 5, 15)) },
        }),
      );
    };
    await close(b, 2011);
    const afterB = await archive();
    expect(afterB.pagination.total).toBe(before.pagination.total);
    expect(afterB.years).not.toContain(2011);
    await close(a, 2012);
    const afterA = await archive();
    expect(afterA.pagination.total).toBe(before.pagination.total + 1);
    expect(afterA.years).toContain(2012);
    // The task list's count, the same way.
    const tasksBefore = (await listTasks(await as(reader), { scope: 'all', limit: 1 })).pagination.total;
    await createTask(await as(b.director), newId(), {
      unitId: b.id,
      title: `Zahl ${word('B')}`,
      assigneeUserId: b.director,
      dueOn: dayFromToday(2),
    });
    expect((await listTasks(await as(reader), { scope: 'all', limit: 1 })).pagination.total).toBe(tasksBefore);
  });
});
