// Slice 2a part 3: master data (rules MD-1 to MD-9; PLAT-61, PLAT-62, PLAT-63). Central values, a
// hotel's local values with their mapping and review, the synonym check, and "never deleted"; and
// taking a department out of the central list (E-11).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError, buildAuthContext, disconnectDb, newId } from '../src';
import { createDepartment, listDepartments, setDepartmentActive, setUnitDepartment } from '../src/modules/hr/departments.service';
import { changeAssignment, createEmployee, getEmployee } from '../src/modules/hr/employees.service';
import { stopSenderBoss } from '../src/platform/jobs';
import {
  createMasterValue,
  deactivateMasterValue,
  getMasterValue,
  listMasterLists,
  listMasterValues,
  pickMasterValues,
  reactivateMasterValue,
  reviewMasterValue,
  updateMasterValue,
} from '../src/platform/masterdata/masterdata.service';
import { clearGrantCache } from '../src/platform/rights/engine/context';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, functionValues, system, historyOf } from './helpers';

const LIST = 'employee-function';
let unitA: string;
let unitB: string;
let admin: string;
let directorA: string;
let directorB: string;
let employeeA: string;

const sa = () => buildAuthContext(admin);
const laA = () => buildAuthContext(directorA);
const laB = () => buildAuthContext(directorB);
const empA = () => buildAuthContext(employeeA);

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
let counter = 0;
/** A name no other test uses. */
const name = (word: string) => `${word} ${Date.now().toString(36)}${(counter += 1)}`;

const central = async (label = name('Zentral'), extra: { synonyms?: string[]; labelEn?: string } = {}) =>
  createMasterValue(await sa(), newId(), { listKey: LIST, label, ...extra });
const local = async (centralId: string, label = name('Lokal'), ctx = laA, unitId = unitA) =>
  createMasterValue(await ctx(), newId(), { listKey: LIST, label, unitId, centralMappingId: centralId });

/** E-10: an employee's function is a value of the list `employee-function`; the ones this file uses, by name. */
let functions: Record<string, string> = {};
const fn = (label: string) => functions[label] as string;

beforeAll(async () => {
  functions = await functionValues(['Rezeption']);
  unitA = await createUnit('XMA');
  unitB = await createUnit('XMB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  employeeA = await createUser();
  await assignRole(employeeA, 'EMP', unitA);
  clearGrantCache();
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('master data: the lists', () => {
  it('names the governed lists; a list with a table of its own points to its screen', async () => {
    const view = await listMasterLists(await sa());
    expect(view.may).toEqual({ central: true, local: true });
    expect(view.lists.map((list) => list.key)).toEqual([
      'department',
      'employee-function',
      'document-type',
      'working-time-model',
      'area-type',
      // Step 5: shift models.
      'shift-model',
      // Step 6, part 2: the temporary statuses (Besprechung, Schulung, Außentermin).
      'presence-status',
    ]);
    expect(view.lists[0]).toMatchObject({ storage: 'OWN_TABLE', screen: '/admin/employees?tab=departments', counts: null });
    expect(view.lists[1]).toMatchObject({ storage: 'GENERIC', allowsLocal: true, reviewLocal: true, screen: null });
    // A hotel director reads them for the own hotel; an employee does not.
    expect((await listMasterLists(await laA(), unitA)).may).toEqual({ central: false, local: true });
    expect(await answer(listMasterLists(await empA(), unitA))).toBe('PERMISSION_DENIED');
    // The values of a list that has its own table are not kept here.
    expect(await answer(listMasterValues(await sa(), 'department'))).toBe('NOT_FOUND');
    expect(await answer(listMasterValues(await sa(), 'no-such-list'))).toBe('NOT_FOUND');
  });
});

describe('master data: central values (MD-1, MD-2)', () => {
  it('Central adds a value with an English name and synonyms; the code comes from the name; the same request again returns it', async () => {
    const id = newId();
    const label = name('Empfangsleitung Ä');
    const made = await createMasterValue(await sa(), id, {
      listKey: LIST,
      label,
      labelEn: 'Head of reception',
      synonyms: [' FO-Leitung ', 'fo-leitung', label],
    });
    expect(made).toMatchObject({
      label,
      labelEn: 'Head of reception',
      origin: 'CENTRAL',
      unit: null,
      reviewStatus: 'NOT_REQUIRED',
      active: true,
      used: 0,
    });
    // Trimmed, without doubles and without the name itself.
    expect(made.synonyms).toEqual(['FO-Leitung']);
    expect((await historyOf(await sa(), 'MasterValue', made.id as string)).map((entry) => entry.action)).toEqual(['CREATE']);
    const stored = await system((tx) => tx.masterValue.findUniqueOrThrow({ where: { id } }));
    expect(stored.code).toMatch(/^empfangsleitung-ae-[a-z0-9]+$/);
    expect((await createMasterValue(await sa(), id, { listKey: LIST, label: 'something else' })).label).toBe(label);
  });

  it('a hotel director cannot add, change or deactivate a central value; an employee reads nothing', async () => {
    const value = await central();
    expect(await answer(createMasterValue(await laA(), newId(), { listKey: LIST, label: name('Fremd') }))).toBe('PERMISSION_DENIED');
    expect(await answer(updateMasterValue(await laA(), value.id, { version: value.version, label: name('Neu') }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(deactivateMasterValue(await laA(), value.id, { version: value.version }))).toBe('PERMISSION_DENIED');
    expect(await answer(getMasterValue(await empA(), value.id))).toBe('PERMISSION_DENIED');
    // The director reads it: central values are what the hotel's forms offer.
    expect((await getMasterValue(await laA(), value.id)).may).toEqual({ edit: false, review: false });
  });

  it('names are unique in the list, whatever the case, also against synonyms; only the fields sent change', async () => {
    const first = await central(name('Hausdame'), { synonyms: ['Gouvernante X1'] });
    expect(await answer(central(first.label.toUpperCase()))).toBe('VALUE_NAME_TAKEN');
    expect(await answer(central('gouvernante x1'))).toBe('VALUE_NAME_TAKEN');
    const second = await central();
    await expect(updateMasterValue(await sa(), second.id, { version: second.version, label: ` ${first.label} ` })).rejects.toMatchObject({
      code: 'VALUE_NAME_TAKEN',
      details: [{ field: 'label' }],
    });
    await expect(updateMasterValue(await sa(), second.id, { version: second.version, synonyms: [first.label] })).rejects.toMatchObject({
      code: 'VALUE_NAME_TAKEN',
      details: [{ field: 'synonyms' }],
    });
    const renamed = await updateMasterValue(await sa(), first.id, { version: first.version, labelEn: 'Head housekeeper' });
    expect(renamed).toMatchObject({
      label: first.label,
      labelEn: 'Head housekeeper',
      synonyms: ['Gouvernante X1'],
      version: first.version + 1,
    });
    // A stale version, and a change that changes nothing.
    expect(await answer(updateMasterValue(await sa(), first.id, { version: first.version, label: name('Alt') }))).toBe('VERSION_CONFLICT');
    expect((await updateMasterValue(await sa(), first.id, { version: renamed.version, labelEn: 'Head housekeeper' })).version).toBe(
      renamed.version,
    );
  });

  it('two equal names at the same moment: one counts, the other is told the name is taken', async () => {
    const label = name('Gleichzeitig');
    const results = await Promise.all([answer(central(label)), answer(central(label)), answer(central(label.toLowerCase()))]);
    expect(results.filter((result) => result === 'ok')).toHaveLength(1);
    expect(results.filter((result) => result === 'VALUE_NAME_TAKEN')).toHaveLength(2);
  });
});

describe("master data: a hotel's local values (MD-3, MD-4)", () => {
  it('a hotel adds its own value, mapped to a central one and marked for review; other hotels do not see it', async () => {
    const parent = await central();
    const mine = await local(parent.id);
    expect(mine).toMatchObject({
      origin: 'LOCAL',
      reviewStatus: 'PENDING',
      centralMapping: { id: parent.id, label: parent.label },
      active: true,
    });
    expect(mine.unit?.id).toBe(unitA);
    expect(mine.may).toEqual({ edit: true, review: false });
    // Another hotel: neither in its list nor by its id.
    expect(await answer(getMasterValue(await laB(), mine.id))).toBe('NOT_FOUND');
    expect(await answer(updateMasterValue(await laB(), mine.id, { version: mine.version, label: name('Fremd') }))).toBe('NOT_FOUND');
    expect((await listMasterValues(await laB(), LIST, { unitId: unitB, q: mine.label })).items).toEqual([]);
    // Central sees it under the central value it belongs to, and may review it.
    const seen = await getMasterValue(await sa(), parent.id);
    expect(seen.mappedLocals).toEqual([{ id: mine.id, label: mine.label, active: true, unitShortName: expect.any(String) }]);
    expect((await getMasterValue(await sa(), mine.id)).may).toEqual({ edit: true, review: true });
    // A director adds only in the own hotel; another hotel answers like a record that is not theirs (R-19).
    expect(await answer(local(parent.id, name('Fremd'), laA, unitB))).toBe('NOT_FOUND');
  });

  it('a local value needs a central value of the same list as its mapping', async () => {
    await expect(createMasterValue(await laA(), newId(), { listKey: LIST, label: name('Ohne'), unitId: unitA })).rejects.toMatchObject({
      code: 'CENTRAL_MAPPING_REQUIRED',
      status: 422,
    });
    const parent = await central();
    const mine = await local(parent.id);
    // Not another local value, not a deactivated one, not something that is no value.
    for (const centralMappingId of [mine.id, newId(), 'x'])
      expect(
        await answer(createMasterValue(await laA(), newId(), { listKey: LIST, label: name('Falsch'), unitId: unitA, centralMappingId })),
      ).toBe('VALIDATION_ERROR');
    const gone = await central();
    await deactivateMasterValue(await sa(), gone.id, { version: gone.version });
    expect(await answer(local(gone.id))).toBe('VALIDATION_ERROR');
    // Synonyms are kept on central values.
    expect(
      await answer(
        createMasterValue(await laA(), newId(), {
          listKey: LIST,
          label: name('Syn'),
          unitId: unitA,
          centralMappingId: parent.id,
          synonyms: ['x'],
        }),
      ),
    ).toBe('VALIDATION_ERROR');
  });

  it('a local name that is a central name or synonym, in any case, is refused and the answer names the central value', async () => {
    const parent = await central(name('Nachtportier'), { synonyms: ['Night Audit Z9'], labelEn: 'Night porter Z9' });
    for (const label of [parent.label, ` ${parent.label.toUpperCase()} `, 'night audit z9', 'NIGHT PORTER Z9']) {
      await expect(local(parent.id, label), label).rejects.toMatchObject({
        code: 'SYNONYM_OF_CENTRAL',
        status: 409,
        details: [{ field: 'label', code: parent.id, message: parent.label }],
      });
    }
    // Renaming an existing local value into one is refused the same way.
    const mine = await local(parent.id);
    expect(await answer(updateMasterValue(await laA(), mine.id, { version: mine.version, label: 'Night Audit Z9' }))).toBe(
      'SYNONYM_OF_CENTRAL',
    );
    // Two local values of one hotel with one name; the same name in another hotel is that hotel's business.
    expect(await answer(local(parent.id, mine.label.toLowerCase()))).toBe('VALUE_NAME_TAKEN');
    expect(await answer(local(parent.id, mine.label, laB, unitB))).toBe('ok');
    // Central cannot take a name a hotel uses for a local value: that value is reviewed instead.
    await expect(central(mine.label)).rejects.toMatchObject({ code: 'VALUE_NAME_TAKEN', details: [{ field: 'label', code: 'local' }] });
  });

  it('written past the service, the database refuses a local synonym, a mapping to a local value and a deletion', async () => {
    const parent = await central(name('Bankett'), { synonyms: ['Veranstaltung Q7'] });
    const mine = await local(parent.id);
    const refused = (statement: Promise<unknown>) =>
      statement.then(
        () => 'accepted',
        (error: unknown) => String((error as { message?: string }).message ?? error),
      );
    const insert = (label: string, mapping: string) =>
      system(
        (tx) => tx.$executeRaw`
          INSERT INTO master_values (id, list_key, unit_id, code, label, is_local, central_mapping_id)
          VALUES (${newId()}::uuid, ${LIST}, ${unitA}::uuid, ${`x-${newId().slice(-12)}`}, ${label}, true, ${mapping}::uuid)`,
      );
    expect(await refused(insert('veranstaltung q7', parent.id))).toMatch(/MASTER_VALUE_SYNONYM_OF_CENTRAL/);
    expect(await refused(insert(parent.label.toUpperCase(), parent.id))).toMatch(/MASTER_VALUE_SYNONYM_OF_CENTRAL/);
    expect(await refused(insert(name('Kette'), mine.id))).toMatch(/MASTER_VALUE_MAPPING_NOT_CENTRAL/);
    // A local value without a mapping, a central one with a hotel.
    expect(
      await refused(
        system(
          (tx) => tx.$executeRaw`
            INSERT INTO master_values (id, list_key, unit_id, code, label, is_local)
            VALUES (${newId()}::uuid, ${LIST}, ${unitA}::uuid, 'x-none', ${name('Frei')}, true)`,
        ),
      ),
    ).toMatch(/master_values_local_mapped/);
    // The app's own role cannot delete a value (PLAT-63); as the hotel it is not even allowed to try.
    const director = await laA();
    const { withScope } = await import('../src/db/scope');
    const { scopeOf } = await import('../src/platform/rights/engine/context');
    expect(
      await refused(withScope(scopeOf(director), (tx) => tx.$executeRaw`DELETE FROM master_values WHERE id = ${mine.id}::uuid`)),
    ).toMatch(/permission denied/);
    // Row-level security: a hotel cannot write a central value, nor a value of another hotel.
    expect(
      await refused(
        withScope(
          scopeOf(director),
          (tx) => tx.$executeRaw`
            INSERT INTO master_values (id, list_key, code, label, is_local) VALUES (${newId()}::uuid, ${LIST}, 'x-central', ${name('Zentral')}, false)`,
        ),
      ),
    ).toMatch(/row-level security/);
    expect(
      await withScope(
        scopeOf(director),
        (tx) => tx.$executeRaw`UPDATE master_values SET label = label || ' x' WHERE id = ${parent.id}::uuid`,
      ),
    ).toBe(0);
  });
});

describe('master data: deactivating (MD-5, MD-6)', () => {
  it('a deactivated value is not offered for new records, stays in the list, and can be reactivated', async () => {
    const value = await central();
    const before = await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: value.label });
    expect(before.items.map((item) => item.id)).toEqual([value.id]);
    const off = await deactivateMasterValue(await sa(), value.id, { version: value.version });
    expect(off).toMatchObject({ active: false, replacedBy: null });
    expect(off.deactivatedAt).not.toBeNull();
    expect((await historyOf(await sa(), 'MasterValue', off.id as string)).map((entry) => entry.action)).toEqual([
      'STATUS_CHANGE',
      'CREATE',
    ]);
    const after = await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: value.label });
    expect(after.items).toEqual([]);
    expect(after.hiddenDeactivated).toBe(before.hiddenDeactivated + 1);
    expect((await listMasterValues(await sa(), LIST, { status: 'deactivated', q: value.label })).items.map((v) => v.id)).toEqual([
      value.id,
    ]);
    expect(await answer(deactivateMasterValue(await sa(), value.id, { version: off.version }))).toBe('INVALID_STATE');
    expect(await answer(reactivateMasterValue(await sa(), value.id, { version: value.version }))).toBe('VERSION_CONFLICT');
    const on = await reactivateMasterValue(await sa(), value.id, { version: off.version });
    expect(on).toMatchObject({ active: true, deactivatedAt: null });
    expect(await answer(reactivateMasterValue(await sa(), value.id, { version: on.version }))).toBe('INVALID_STATE');
  });

  it('a replacement is an active value of the same list; it is shown on the deactivated value', async () => {
    const value = await central();
    const other = await central();
    const gone = await central();
    await deactivateMasterValue(await sa(), gone.id, { version: gone.version });
    for (const replacedById of [value.id, gone.id, newId(), 'x'])
      expect(await answer(deactivateMasterValue(await sa(), value.id, { version: value.version, replacedById })), replacedById).toBe(
        'VALIDATION_ERROR',
      );
    const off = await deactivateMasterValue(await sa(), value.id, { version: value.version, replacedById: other.id });
    expect(off.replacedBy).toEqual({ id: other.id, label: other.label });
  });

  it('a central value that local values belong to needs a replacement; the local values then belong to it', async () => {
    const parent = await central();
    const next = await central();
    const mine = await local(parent.id);
    const theirs = await local(parent.id, name('Lokal B'), laB, unitB);
    const seen = await getMasterValue(await sa(), parent.id);
    await expect(deactivateMasterValue(await sa(), parent.id, { version: seen.version })).rejects.toMatchObject({
      code: 'VALUE_HAS_MAPPINGS',
      status: 409,
      details: [{ field: 'replacedById', code: '2' }],
    });
    await deactivateMasterValue(await sa(), parent.id, { version: seen.version, replacedById: next.id });
    expect((await getMasterValue(await laA(), mine.id)).centralMapping).toEqual({ id: next.id, label: next.label });
    expect((await getMasterValue(await laB(), theirs.id)).centralMapping?.id).toBe(next.id);
    // A hotel deactivates its own value, with a central value or another of its own as replacement.
    const off = await deactivateMasterValue(await laA(), mine.id, { version: mine.version + 1, replacedById: next.id });
    expect(off).toMatchObject({ active: false, replacedBy: { id: next.id } });
    expect(await answer(deactivateMasterValue(await laA(), theirs.id, { version: theirs.version + 1 }))).toBe('NOT_FOUND');
  });
});

describe('master data: the review of a local value (MD-7)', () => {
  it('only Central reviews, with a reason, and only once', async () => {
    const parent = await central();
    const mine = await local(parent.id);
    const review = { version: mine.version, outcome: 'KEEP_LOCAL' as const, note: 'Nur in diesem Haus üblich.' };
    expect(await answer(reviewMasterValue(await laA(), mine.id, review))).toBe('PERMISSION_DENIED');
    expect(await answer(reviewMasterValue(await sa(), mine.id, { ...review, note: '  ' }))).toBe('VALIDATION_ERROR');
    expect(await answer(reviewMasterValue(await sa(), parent.id, { ...review, version: parent.version }))).toBe('INVALID_STATE');
    const kept = await reviewMasterValue(await sa(), mine.id, review);
    expect(kept).toMatchObject({ reviewStatus: 'KEPT_LOCAL', reviewNote: review.note, active: true, origin: 'LOCAL' });
    expect(kept.may.review).toBe(false);
    // Slice 2e (AP-3): a value reviewed already says so.
    expect(await answer(reviewMasterValue(await sa(), mine.id, { ...review, version: kept.version }))).toBe('ALREADY_DECIDED');
    // The hotel reads the decision and its reason in the value's history.
    const history = await historyOf(await laA(), 'MasterValue', mine.id);
    expect(history[0]).toMatchObject({ action: 'APPROVE', reason: review.note });
  });

  it('merged: the name becomes a synonym of the central value, the local value is out of use and says where to look', async () => {
    const parent = await central();
    const other = await central();
    const mine = await local(parent.id);
    const merged = await reviewMasterValue(await sa(), mine.id, {
      version: mine.version,
      outcome: 'MERGE',
      mergeIntoId: other.id,
      note: 'Dasselbe wie zentral.',
    });
    expect(merged).toMatchObject({ reviewStatus: 'MERGED', active: false, replacedBy: { id: other.id }, centralMapping: { id: other.id } });
    expect((await getMasterValue(await sa(), other.id)).synonyms).toEqual([mine.label]);
    expect((await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: mine.label })).items.map((item) => item.id)).toEqual([
      other.id,
    ]);
    // The hotel cannot bring it back: a merged value stays out of use (MD-10). Nor add it again: its name is
    // the central value's now.
    expect(await answer(reactivateMasterValue(await laA(), mine.id, { version: merged.version }))).toBe('INVALID_STATE');
    expect(await answer(local(other.id, mine.label))).toBe('SYNONYM_OF_CENTRAL');
    // The central value can still be deactivated with a replacement: the merged value moves along.
    const next = await central();
    const seen = await getMasterValue(await sa(), other.id);
    await deactivateMasterValue(await sa(), other.id, { version: seen.version, replacedById: next.id });
    expect((await getMasterValue(await sa(), mine.id)).centralMapping?.id).toBe(next.id);
  });

  it('merged without naming a value goes to the mapping; a target that is not a central value of the list is refused', async () => {
    const parent = await central();
    const mine = await local(parent.id);
    const second = await local(parent.id);
    expect(
      await answer(reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'MERGE', mergeIntoId: second.id, note: 'x' })),
    ).toBe('VALIDATION_ERROR');
    const merged = await reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'MERGE', note: 'Zentral vorhanden.' });
    expect(merged.replacedBy?.id).toBe(parent.id);
  });

  it('adopted: the value becomes a central one that every hotel is offered', async () => {
    const parent = await central();
    const mine = await local(parent.id);
    expect((await pickMasterValues(await laB(), { listKey: LIST, unitId: unitB, q: mine.label })).items).toEqual([]);
    const adopted = await reviewMasterValue(await sa(), mine.id, {
      version: mine.version,
      outcome: 'ADOPT_CENTRAL',
      note: 'Für alle Häuser sinnvoll.',
    });
    expect(adopted).toMatchObject({ reviewStatus: 'ADOPTED', origin: 'CENTRAL', unit: null, centralMapping: null, active: true });
    expect((await pickMasterValues(await laB(), { listKey: LIST, unitId: unitB, q: mine.label })).items.map((item) => item.id)).toEqual([
      mine.id,
    ]);
    // The hotel no longer changes it: it is Central's now.
    expect(await answer(updateMasterValue(await laA(), mine.id, { version: adopted.version, label: name('Zurück') }))).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('two reviews at the same moment: one decides, the other is told it was decided already', async () => {
    const parent = await central();
    const mine = await local(parent.id);
    const results = await Promise.all([
      answer(reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'KEEP_LOCAL', note: 'a' })),
      answer(reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'MERGE', note: 'b' })),
    ]);
    expect(results.filter((result) => result === 'ok')).toHaveLength(1);
    // Slice 2e (AP-3): "already decided", whichever came second.
    expect(results.find((result) => result !== 'ok')).toBe('ALREADY_DECIDED');
  });

  it('a rename and a new value with the same name at the same moment: only one gets the name', async () => {
    const value = await central();
    const label = name('Wettlauf');
    const results = await Promise.all([
      answer(updateMasterValue(await sa(), value.id, { version: value.version, label })),
      answer(central(label)),
    ]);
    expect(results.sort()).toEqual(['VALUE_NAME_TAKEN', 'ok']);
  });
});

describe('master data: the list of values and picking', () => {
  it('filters, searches by name or synonym, sorts and pages; a hotel gets the central values and its own', async () => {
    const tag = `Filter${Date.now().toString(36)}`;
    const a = await central(`${tag} Alpha`, { synonyms: [`${tag}-syn`] });
    const b = await central(`${tag} Beta`);
    const mine = await local(a.id, `${tag} Gamma`);
    await local(a.id, `${tag} Delta`, laB, unitB);
    await deactivateMasterValue(await sa(), b.id, { version: b.version });
    const labels = async (ctx: typeof sa, query: Parameters<typeof listMasterValues>[2]) =>
      (await listMasterValues(await ctx(), LIST, { q: tag, ...query })).items.map((v) => v.label.replace(`${tag} `, ''));
    expect(await labels(sa, {})).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect(await labels(sa, { sort: '-name' })).toEqual(['Gamma', 'Delta', 'Beta', 'Alpha']);
    expect(await labels(sa, { sort: 'origin' })).toEqual(['Alpha', 'Beta', 'Delta', 'Gamma']);
    expect(await labels(sa, { status: 'active' })).toEqual(['Alpha', 'Delta', 'Gamma']);
    expect(await labels(sa, { status: 'deactivated' })).toEqual(['Beta']);
    expect(await labels(sa, { status: 'to-review' })).toEqual(['Delta', 'Gamma']);
    expect(await labels(sa, { unitId: unitA })).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(await labels(laA, { unitId: unitA })).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect((await listMasterValues(await sa(), LIST, { q: `${tag}-syn` })).items.map((v) => v.id)).toEqual([a.id]);
    const paged = await listMasterValues(await sa(), LIST, { q: tag, limit: 3, page: 9 });
    expect(paged.pagination).toEqual({ page: 2, limit: 3, total: 4 });
    expect(paged.items.map((v) => v.id)).toEqual([mine.id]);
    expect(await answer(listMasterValues(await sa(), LIST, { sort: 'code' }))).toBe('VALIDATION_ERROR');
    // A director asks for the own hotel only; an employee has no business on these screens.
    expect(await answer(listMasterValues(await laA(), LIST, { unitId: unitB }))).toBe('UNIT_OUT_OF_SCOPE');
    expect(await answer(listMasterValues(await empA(), LIST, { unitId: unitA }))).toBe('PERMISSION_DENIED');
  });

  it('picking: active values of the hotel, local ones marked, in parts; only for people of that hotel', async () => {
    const tag = `Pick${Date.now().toString(36)}`;
    const parent = await central(`${tag} 0`);
    for (const n of [1, 2, 3]) await central(`${tag} ${n}`);
    const mine = await local(parent.id, `${tag} 4`);
    const first = await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: tag, limit: 3 });
    expect(first.items).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const rest = await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: tag, limit: 3, cursor: first.nextCursor });
    expect(rest.nextCursor).toBeNull();
    const all = [...first.items, ...rest.items];
    expect(all).toHaveLength(5);
    expect(all.find((item) => item.id === mine.id)).toMatchObject({ local: true, toReview: true });
    // The signs % and _ are plain characters; another hotel is not offered this hotel's value.
    expect((await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: '%' })).items).toEqual([]);
    // A name with the sign in it: found by it, and the sign is not "anything".
    const withSign = await central(`${tag} Rabatt 50% Kasse`);
    await central(`${tag} Rabatt 500 Kasse`);
    expect((await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: '50% Kasse' })).items.map((item) => item.id)).toEqual([
      withSign.id,
    ]);
    expect((await pickMasterValues(await empA(), { listKey: LIST, unitId: unitA, q: 'Rabatt 50_ Kasse' })).items).toEqual([]);
    expect((await pickMasterValues(await laB(), { listKey: LIST, unitId: unitB, q: tag })).items.map((item) => item.id)).not.toContain(
      mine.id,
    );
    expect(await answer(pickMasterValues(await empA(), { listKey: LIST, unitId: unitB }))).toBe('NOT_FOUND');
    expect(await answer(pickMasterValues(await empA(), { listKey: 'department', unitId: unitA }))).toBe('NOT_FOUND');
  });
});

describe('departments: out of the central list and back (E-11)', () => {
  const department = async () => {
    const tag = Date.now().toString(36).slice(-4).toUpperCase() + String((counter += 1));
    return createDepartment(await sa(), newId(), { code: `X${tag}`.replace(/[^A-Z0-9]/g, 'X').slice(0, 10), name: name('Abteilung') });
  };
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

  it('a department no hotel has people in goes out of the list; the hotels that had it lose it, and none can switch it on', async () => {
    const made = await department();
    await setUnitDepartment(await laA(), unitA, made.id, true);
    await setUnitDepartment(await laB(), unitB, made.id, true);
    // Only Central, with the version it read.
    expect(await answer(setDepartmentActive(await laA(), made.id, { version: made.version, active: false }))).toBe('PERMISSION_DENIED');
    expect(await answer(setDepartmentActive(await sa(), made.id, { version: made.version + 5, active: false }))).toBe('VERSION_CONFLICT');
    expect(await answer(setDepartmentActive(await sa(), made.id, { version: made.version, active: true }))).toBe('INVALID_STATE');
    const out = await setDepartmentActive(await sa(), made.id, { version: made.version, active: false });
    expect(out).toMatchObject({ active: false, version: made.version + 1 });
    const inA = (await listDepartments(await laA(), unitA)).items.find((row) => row.id === made.id);
    expect(inA).toMatchObject({ active: false, inUnit: { active: false } });
    expect((await listDepartments(await laB(), unitB)).items.find((row) => row.id === made.id)?.inUnit?.active).toBe(false);
    expect(await answer(setUnitDepartment(await laA(), unitA, made.id, true))).toBe('INVALID_STATE');
    expect(await answer(setDepartmentActive(await sa(), made.id, { version: out.version, active: false }))).toBe('INVALID_STATE');
    // Back in: hotels switch it on again themselves.
    const back = await setDepartmentActive(await sa(), made.id, { version: out.version, active: true });
    expect(back.active).toBe(true);
    expect((await setUnitDepartment(await laA(), unitA, made.id, true)).inUnit?.active).toBe(true);
  });

  it('a department with a current or future employee in any hotel stays in the list', async () => {
    const made = await department();
    await setUnitDepartment(await laA(), unitA, made.id, true);
    const inB = await setUnitDepartment(await laB(), unitB, made.id, true);
    const person = await createEmployee(await laB(), newId(), {
      employeeNumber: `XM${Date.now().toString(36)}${(counter += 1)}`,
      firstName: 'Nora',
      lastName: 'Abteil',
      email: `nora-${newId()}@example.test`,
      phone: '+49 331 555 2020',
      entryDate: today(),
      unitId: unitB,
      unitDepartmentId: inB.inUnit?.unitDepartmentId as string,
      functionValueId: fn('Rezeption'),
    });
    await expect(setDepartmentActive(await sa(), made.id, { version: made.version, active: false })).rejects.toMatchObject({
      code: 'DEPARTMENT_IN_USE',
      status: 409,
      details: [{ field: 'hotels', code: '1' }],
    });
    // Nothing was switched off on the way.
    expect((await listDepartments(await laA(), unitA)).items.find((row) => row.id === made.id)?.inUnit?.active).toBe(true);
    expect(person.assignments[0]?.departmentName).toBeTruthy();
  });

  it('out of the list and "switch on in a hotel" at the same moment: never a hotel with a department that is out', async () => {
    for (let round = 0; round < 4; round += 1) {
      const made = await department();
      await Promise.all([
        answer(setDepartmentActive(await sa(), made.id, { version: made.version, active: false })),
        answer(setUnitDepartment(await laA(), unitA, made.id, true)),
        answer(setUnitDepartment(await laB(), unitB, made.id, true)),
      ]);
      const [row] = await system((tx) =>
        tx.department.findMany({ where: { id: made.id }, include: { units: { where: { active: true } } } }),
      );
      // Either it stayed in the list (a hotel came first; Central is asked to look again), or it is out and no hotel has it.
      if (!row?.active) expect(row?.units, `round ${round}`).toEqual([]);
    }
  });
});

describe('the employee function is a value of the list (E-10, decision D-7)', () => {
  let department: string;
  const person = (overrides: Record<string, unknown> = {}) => ({
    employeeNumber: `XF${Date.now().toString(36)}${(counter += 1)}`,
    firstName: 'Mara',
    lastName: 'Funktion',
    email: `mara-${newId()}@example.test`,
    phone: '+49 331 555 3030',
    entryDate: '2025-01-01',
    unitId: unitA,
    unitDepartmentId: department,
    functionValueId: fn('Rezeption'),
    ...overrides,
  });

  beforeAll(async () => {
    const made = await createDepartment(await sa(), newId(), {
      code: `XF${Date.now().toString(36).slice(-4).toUpperCase()}`,
      name: name('Abteilung F'),
    });
    department = (await setUnitDepartment(await laA(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
  });

  it('an employee gets a central value or one of the own hotel; a deactivated one, one of another hotel or of another list is refused', async () => {
    const parent = await central();
    const mine = await local(parent.id);
    const theirs = await local(parent.id, name('Lokal B'), laB, unitB);
    const gone = await central();
    await deactivateMasterValue(await sa(), gone.id, { version: gone.version });
    const created = await createEmployee(await laA(), newId(), person({ functionValueId: mine.id }));
    expect(created.assignments[0]).toMatchObject({ functionValueId: mine.id, functionTitle: mine.label });
    expect(
      (await historyOf(await laA(), 'Employee', created.id as string)).find((entry) => entry.action === 'CREATE')?.changes,
    ).toContainEqual({
      field: 'function',
      old: null,
      new: mine.label,
    });
    for (const functionValueId of [theirs.id, gone.id, newId(), 'x'])
      await expect(createEmployee(await laA(), newId(), person({ functionValueId })), functionValueId).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'functionValueId' }],
      });
    // Changing the function: the same rule; the history names both functions.
    const row = created.assignments[0];
    const change = { version: row?.version as number, effectiveFrom: row?.effectiveFrom as string, unitDepartmentId: department };
    expect(await answer(changeAssignment(await laA(), created.id, row?.id as string, { ...change, functionValueId: gone.id }))).toBe(
      'VALIDATION_ERROR',
    );
    const changed = await changeAssignment(await laA(), created.id, row?.id as string, { ...change, functionValueId: parent.id });
    expect(changed.assignments[0]?.functionTitle).toBe(parent.label);
    expect((await historyOf(await laA(), 'Employee', changed.id as string))[0]?.changes).toContainEqual({
      field: 'function',
      old: mine.label,
      new: parent.label,
    });
  });

  it('"used" counts the assignments that carry a value, and a deactivated value stays on the record', async () => {
    const value = await central();
    const first = await createEmployee(await laA(), newId(), person({ functionValueId: value.id }));
    await createEmployee(await laA(), newId(), person({ functionValueId: value.id }));
    const seen = await getMasterValue(await sa(), value.id);
    expect(seen.used).toBe(2);
    expect(seen.usedIn).toEqual([{ noun: 'employees', count: 2 }]);
    expect((await listMasterValues(await sa(), LIST, { q: value.label })).items[0]?.used).toBe(2);
    // Another hotel's director sees the value, but not this hotel's people: nothing of them is counted for him.
    expect((await getMasterValue(await laB(), value.id)).used).toBe(0);
    const off = await deactivateMasterValue(await sa(), value.id, { version: seen.version });
    expect(off.used).toBe(2);
    const record = await getEmployee(await laA(), first.id);
    expect(record.assignments[0]?.functionTitle).toBe(value.label);
    // The department can still be changed while the old function stays: a deactivated value stays on old records.
    const other = await createDepartment(await sa(), newId(), {
      code: `XG${Date.now().toString(36).slice(-4).toUpperCase()}`,
      name: name('Abteilung G'),
    });
    const otherInA = (await setUnitDepartment(await laA(), unitA, other.id, true)).inUnit?.unitDepartmentId as string;
    const row = record.assignments[0];
    const moved = await changeAssignment(await laA(), first.id, row?.id as string, {
      version: row?.version as number,
      effectiveFrom: row?.effectiveFrom as string,
      unitDepartmentId: otherInA,
      functionValueId: value.id,
    });
    expect(moved.assignments[0]).toMatchObject({ unitDepartmentId: otherInA, functionValueId: value.id });
  });

  it("a merge moves the hotel's employees to the central value", async () => {
    const parent = await central();
    const mine = await local(parent.id);
    const created = await createEmployee(await laA(), newId(), person({ functionValueId: mine.id }));
    expect((await getMasterValue(await laA(), mine.id)).used).toBe(1);
    const merged = await reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'MERGE', note: 'Zentral vorhanden.' });
    expect(merged.used).toBe(0);
    expect((await getMasterValue(await sa(), parent.id)).used).toBe(1);
    expect((await getEmployee(await laA(), created.id)).assignments[0]).toMatchObject({
      functionValueId: parent.id,
      functionTitle: parent.label,
    });
  });

  it('a merge and "give someone this function" at the same moment: nobody is left on the merged value', async () => {
    for (let round = 0; round < 3; round += 1) {
      const parent = await central();
      const mine = await local(parent.id);
      const results = await Promise.all([
        answer(reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'MERGE', note: 'x' })),
        answer(createEmployee(await laA(), newId(), person({ functionValueId: mine.id }))),
        answer(createEmployee(await laA(), newId(), person({ functionValueId: mine.id }))),
      ]);
      expect(results[0], `round ${round}`).toBe('ok');
      // Each of the two came first (and was moved) or came after (and is told the value is out of use).
      for (const result of results.slice(1)) expect(['ok', 'VALIDATION_ERROR']).toContain(result);
      expect(await system((tx) => tx.employeeUnit.count({ where: { functionValueId: mine.id } })), `round ${round}`).toBe(0);
    }
  });
});

describe('the migration employee_function_value (D-7)', () => {
  it("turns every function text into one central value and keeps everybody's function", async () => {
    // The two statements of the migration that do the work, taken from its file and run on texts put
    // back for the test, in a transaction that is rolled back.
    const file = readFileSync(
      join(import.meta.dirname, '../prisma/migrations/20261126130000_employee_function_value/migration.sql'),
      'utf8',
    );
    const insert = /WITH texts AS[\s\S]*?FROM numbered;/.exec(file)?.[0];
    const update = /UPDATE employee_units eu[\s\S]*?;/.exec(file)?.[0];
    expect(insert && update).toBeTruthy();

    const made = await createDepartment(await sa(), newId(), {
      code: `XH${Date.now().toString(36).slice(-4).toUpperCase()}`,
      name: name('Abteilung H'),
    });
    const department = (await setUnitDepartment(await laA(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
    const tag = Date.now().toString(36);
    const texts = [`Küche ${tag}`, ` küche ${tag} `, `Kueche ${tag}`, `Bar/Lounge ${tag}`, `!!! ${tag} ???`, 'Rezeption'];
    const people: string[] = [];
    for (const [index] of texts.entries()) {
      const created = await createEmployee(await laA(), newId(), {
        employeeNumber: `XI${tag}${index}`,
        firstName: 'Mia',
        lastName: `Migration ${index}`,
        email: `mia-${newId()}@example.test`,
        phone: '+49 331 555 4040',
        entryDate: '2025-01-01',
        unitId: unitA,
        unitDepartmentId: department,
        functionValueId: fn('Rezeption'),
      });
      people.push(created.id);
    }

    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      // The state before the migration: the text is there, the value is not.
      await client.query(`ALTER TABLE employee_units ADD COLUMN function_title text`);
      await client.query(`ALTER TABLE employee_units ALTER COLUMN function_value_id DROP NOT NULL`);
      await client.query(`UPDATE employee_units SET function_title = 'Rezeption'`);
      for (const [index, text] of texts.entries())
        await client.query(`UPDATE employee_units SET function_title = $1, function_value_id = NULL WHERE employee_id = $2`, [
          text,
          people[index],
        ]);
      await client.query(`UPDATE employee_units SET function_value_id = NULL`);
      const before = await client.query(
        `SELECT count(*)::int AS n FROM master_values WHERE list_key = 'employee-function' AND unit_id IS NULL`,
      );

      await client.query(insert as string);
      await client.query(update as string);

      // Everybody has a value, and its name is the text they had (case and outer spaces aside).
      const wrong = await client.query(
        `SELECT eu.function_title, v.label FROM employee_units eu LEFT JOIN master_values v ON v.id = eu.function_value_id
          WHERE v.id IS NULL OR lower(btrim(v.label)) <> lower(btrim(eu.function_title)) OR v.unit_id IS NOT NULL OR v.list_key <> 'employee-function'`,
      );
      expect(wrong.rows).toEqual([]);
      // Texts that differ only in case or outer spaces share one value; "Kueche" is a word of its own.
      const mine = await client.query(
        `SELECT eu.employee_id, v.id, v.code, v.label FROM employee_units eu JOIN master_values v ON v.id = eu.function_value_id WHERE eu.employee_id = ANY($1::uuid[])`,
        [people],
      );
      const of = (index: number) =>
        mine.rows.find((row: { employee_id: string }) => row.employee_id === people[index]) as { id: string; code: string; label: string };
      expect(of(0).id).toBe(of(1).id);
      expect(of(2).id).not.toBe(of(0).id);
      // Two names that end in the same code get a number; a name without a letter still gets a code.
      expect(new Set([of(0).code, of(2).code]).size).toBe(2);
      expect([of(0).code, of(2).code].sort()[0]).toBe(`kueche-${tag}`);
      expect(of(3).code).toBe(`bar-lounge-${tag}`);
      expect(of(4).code).toBe(tag);
      // "Rezeption" existed as a central value: it is used, not made a second time.
      expect(of(5).id).toBe(fn('Rezeption'));
      const after = await client.query(
        `SELECT count(*)::int AS n FROM master_values WHERE list_key = 'employee-function' AND unit_id IS NULL`,
      );
      expect(after.rows[0].n - before.rows[0].n).toBe(4);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await pool.end();
    }
  });
});

// Review 04, F-23 (rule MD-10), each point first seen failing.
describe('review 04: small points of master data (MD-10)', () => {
  it('a merge does not make another hotel’s value of the same name unusable: its name is added once no hotel uses it', async () => {
    const target = await central();
    const word = name('Hausdame');
    const inA = await local(target.id, word);
    const inB = await local(target.id, word, laB, unitB);
    await reviewMasterValue(await sa(), inA.id, { version: inA.version, outcome: 'MERGE', note: 'Wie zentral.' });
    // Hotel B still uses the word as its own value: it can still be changed, and the central value has not taken the word.
    expect((await getMasterValue(await sa(), target.id)).synonyms).toEqual([]);
    const stillB = await getMasterValue(await laB(), inB.id);
    expect(await answer(updateMasterValue(await laB(), inB.id, { version: stillB.version, sortOrder: 7 }))).toBe('ok');
    // Once hotel B's value is merged too, the word becomes the central value's synonym.
    const again = await getMasterValue(await sa(), inB.id);
    await reviewMasterValue(await sa(), inB.id, { version: again.version, outcome: 'MERGE', note: 'Wie zentral.' });
    expect((await getMasterValue(await sa(), target.id)).synonyms).toEqual([word]);
  });

  it('a deactivated value is not changed; a merged value is not brought back', async () => {
    const value = await central();
    const off = await deactivateMasterValue(await sa(), value.id, { version: value.version });
    expect(await answer(updateMasterValue(await sa(), value.id, { version: off.version, label: name('Umbenannt') }))).toBe('INVALID_STATE');
    expect(await answer(updateMasterValue(await sa(), value.id, { version: off.version, sortOrder: 3 }))).toBe('INVALID_STATE');
    // Brought back, it can be changed again.
    const on = await reactivateMasterValue(await sa(), value.id, { version: off.version });
    expect(await answer(updateMasterValue(await sa(), value.id, { version: on.version, sortOrder: 3 }))).toBe('ok');

    const target = await central();
    const mine = await local(target.id);
    const merged = await reviewMasterValue(await sa(), mine.id, { version: mine.version, outcome: 'MERGE', note: 'Wie zentral.' });
    expect(await answer(updateMasterValue(await laA(), mine.id, { version: merged.version, label: name('Anders') }))).toBe('INVALID_STATE');
    expect(await answer(reactivateMasterValue(await laA(), mine.id, { version: merged.version }))).not.toBe('ok');
    expect(await getMasterValue(await laA(), mine.id)).toMatchObject({ active: false, reviewStatus: 'MERGED', label: mine.label });
  });

  it('a local value is not brought back onto a central value that is out of use', async () => {
    const target = await central();
    const mine = await local(target.id);
    const off = await deactivateMasterValue(await laA(), mine.id, { version: mine.version });
    const fresh = await getMasterValue(await sa(), target.id);
    await deactivateMasterValue(await sa(), target.id, { version: fresh.version });
    expect(await answer(reactivateMasterValue(await laA(), mine.id, { version: off.version }))).toBe('VALIDATION_ERROR');
    expect((await getMasterValue(await laA(), mine.id)).active).toBe(false);
    // With the central value back in use, it works.
    const offTarget = await getMasterValue(await sa(), target.id);
    await reactivateMasterValue(await sa(), target.id, { version: offTarget.version });
    expect(await answer(reactivateMasterValue(await laA(), mine.id, { version: off.version }))).toBe('ok');
  });

  it('Central has no local values', async () => {
    const centralUnit =
      (await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } })))?.id ??
      (await createUnit('XMZ', 'CENTRAL'));
    clearGrantCache();
    const target = await central();
    expect(
      await answer(
        createMasterValue(await sa(), newId(), {
          listKey: LIST,
          label: name('Zentrale lokal'),
          unitId: centralUnit,
          centralMappingId: target.id,
        }),
      ),
    ).toBe('NOT_AVAILABLE_FOR_UNIT_TYPE');
    // A hotel still gets one.
    expect(await answer(local(target.id))).toBe('ok');
  });
});
