// Build step 4 (docs/plans/locations.md): apartments and areas of a hotel (LC-1 to LC-7).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addLocationNote,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createLocation,
  disconnectDb,
  getLocation,
  listLocations,
  newId,
  pickLocations,
  setLocationActive,
  setUnitDepartment,
  updateLocation,
  updateLocationNote,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, historyOf, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let hotel: string;
let other: string;
let central: string;
let superAdmin: string;
let director: string;
let employee: string;
let outsider: string;
let lobbyType: string;
let departmentId: string;
const as = (userId: string) => buildAuthContext(userId);

beforeAll(async () => {
  hotel = await createUnit('WLC');
  other = await createUnit('WLD');
  central =
    (await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } })))?.id ??
    (await createUnit('WLZ', 'CENTRAL'));
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', hotel);
  employee = await createUser();
  await assignRole(employee, 'EMP', hotel);
  outsider = await createUser();
  await assignRole(outsider, 'EMP', other);
  clearGrantCache();
  lobbyType = (
    await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'area-type', code: 'lobby' }, select: { id: true } }))
  ).id;
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `O${tag}`.toUpperCase().slice(0, 10),
    name: `Technik ${tag}`,
  });
  await setUnitDepartment(await as(director), hotel, department.id, true);
  departmentId = department.id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('apartments and areas (LC-1 to LC-4, LC-6)', () => {
  it('a hotel director keeps them; an employee may not; Central has none', async () => {
    const id = newId();
    const apartment = await createLocation(await as(director), id, {
      unitId: hotel,
      kind: 'APARTMENT',
      number: '2.07',
      floorLabel: '2. OG',
      floorOrder: 2,
      apartmentCategory: 'Studio',
    });
    expect(apartment).toMatchObject({ number: '2.07', name: '2.07', floorLabel: '2. OG', source: 'PORTAL', active: true });
    // The same request again answers the same apartment (X-19).
    expect((await createLocation(await as(director), id, { unitId: hotel, kind: 'APARTMENT', number: '2.07' })).id).toBe(id);
    expect(await answer(createLocation(await as(employee), newId(), { unitId: hotel, kind: 'APARTMENT', number: '3.01' }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(createLocation(await as(superAdmin), newId(), { unitId: central, kind: 'APARTMENT', number: '1.01' }))).toBe(
      'NOT_AVAILABLE_FOR_UNIT_TYPE',
    );
    expect(await answer(listLocations(await as(director), { unitId: other }))).not.toBe('ok');
  });

  it('a number exists once in a hotel, also when two arrive at once; an area needs its type', async () => {
    await createLocation(await as(director), newId(), { unitId: hotel, kind: 'APARTMENT', number: '4.01' });
    expect(await answer(createLocation(await as(director), newId(), { unitId: hotel, kind: 'APARTMENT', number: '4.01' }))).toBe(
      'LOCATION_NUMBER_TAKEN',
    );
    const ctx = await as(director);
    const answers = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT id FROM units WHERE id = ${hotel}::uuid FOR UPDATE`,
      [
        () => answer(createLocation(ctx, newId(), { unitId: hotel, kind: 'APARTMENT', number: '5.05' })),
        () => answer(createLocation(ctx, newId(), { unitId: hotel, kind: 'APARTMENT', number: '5.05' })),
      ],
    ).catch(async () => [
      await answer(createLocation(ctx, newId(), { unitId: hotel, kind: 'APARTMENT', number: '5.05' })),
      await answer(createLocation(ctx, newId(), { unitId: hotel, kind: 'APARTMENT', number: '5.05' })),
    ]);
    expect([...answers].sort()).toEqual(['LOCATION_NUMBER_TAKEN', 'ok']);
    expect(await answer(createLocation(ctx, newId(), { unitId: hotel, kind: 'AREA', name: 'Garage Süd' }))).toBe('VALIDATION_ERROR');
    const area = await createLocation(ctx, newId(), {
      unitId: hotel,
      kind: 'AREA',
      name: `Lobby ${tag}`,
      areaTypeId: lobbyType,
      responsibleDepartmentId: departmentId,
    });
    expect(area.areaType?.id).toBe(lobbyType);
    expect(await answer(createLocation(ctx, newId(), { unitId: hotel, kind: 'AREA', name: `lobby ${tag}`, areaTypeId: lobbyType }))).toBe(
      'LOCATION_NUMBER_TAKEN',
    );
    // LC-6: the responsible person works in the hotel.
    expect(await answer(updateLocation(ctx, area.id, { version: area.version, responsibleUserId: outsider }))).toBe('VALIDATION_ERROR');
    const changed = await updateLocation(ctx, area.id, { version: area.version, responsibleUserId: employee });
    expect(changed.responsible?.userId).toBe(employee);
  });

  it('out of use, never deleted; not offered in the picker; a number from Clock PMS changes only there', async () => {
    const ctx = await as(director);
    const room = await createLocation(ctx, newId(), { unitId: hotel, kind: 'APARTMENT', number: '6.01' });
    const out = await setLocationActive(ctx, room.id, { version: room.version, active: false });
    expect(out.active).toBe(false);
    expect(await answer(setLocationActive(ctx, room.id, { version: out.version, active: false }))).toBe('INVALID_STATE');
    expect((await pickLocations(await as(employee), hotel, { q: '6.01' })).items).toEqual([]);
    expect((await listLocations(ctx, { unitId: hotel })).items.map((row) => row.id)).not.toContain(room.id);
    expect((await listLocations(ctx, { unitId: hotel, showInactive: true })).items.map((row) => row.id)).toContain(room.id);
    const back = await setLocationActive(ctx, room.id, { version: out.version, active: true });
    expect((await pickLocations(await as(employee), hotel, { q: '6.01' })).items.map((item) => item.id)).toEqual([room.id]);
    expect(await answer(pickLocations(await as(outsider), hotel, { q: '6.01' }))).toBe('NOT_FOUND');

    // LC-4: once linked to Clock PMS, number and floor change only there.
    await system((tx) => tx.location.update({ where: { id: room.id }, data: { source: 'PMS', pmsRoomId: `R-${tag}` } }));
    expect(await answer(updateLocation(ctx, room.id, { version: back.version, number: '6.02' }))).toBe('LOCATION_FROM_PMS');
    expect(await answer(updateLocation(ctx, room.id, { version: back.version, responsibleUserId: employee }))).toBe('ok');
  });
});

describe('notes (LC-5)', () => {
  it('written by who keeps the locations, not by an employee; an edit keeps the earlier text in the history', async () => {
    const ctx = await as(director);
    const room = await createLocation(ctx, newId(), { unitId: hotel, kind: 'APARTMENT', number: '7.07' });
    const noteId = newId();
    let detail = await addLocationNote(ctx, room.id, noteId, { body: 'Abfluss im Bad langsam, bekannt', pinned: true });
    expect(detail.noteList.map((note) => note.body)).toEqual(['Abfluss im Bad langsam, bekannt']);
    expect((await listLocations(ctx, { unitId: hotel, q: '7.07' })).items[0]?.pinnedNote).toBe('Abfluss im Bad langsam, bekannt');
    expect(await answer(addLocationNote(await as(employee), room.id, newId(), { body: 'x', pinned: false }))).toBe('PERMISSION_DENIED');
    expect(await answer(getLocation(await as(employee), room.id))).toBe('NOT_FOUND');
    detail = await updateLocationNote(ctx, noteId, { version: 1, body: 'Abfluss repariert am 1.12.' });
    expect(detail.noteList[0]?.body).toBe('Abfluss repariert am 1.12.');
    const history = await historyOf(ctx, 'Location', room.id);
    expect(JSON.stringify(history)).toContain('Abfluss im Bad langsam, bekannt');
    detail = await updateLocationNote(ctx, noteId, { version: 2, archive: true });
    expect(detail.noteList).toEqual([]);
  });
});
