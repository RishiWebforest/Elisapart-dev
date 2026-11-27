// Slice 2e part 1: templates (SA-09; TP-1 to TP-6): central and a hotel's own, locked or adjustable,
// versions that never change, a hotel's copy, deactivating.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  copyTemplate,
  createTemplate,
  disconnectDb,
  getTemplate,
  listTemplates,
  newId,
  setTemplateActive,
  updateTemplate,
  usableTemplates,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let director: string;
let directorB: string;
let anna: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const unique = (name: string) => `${name} ${newId().slice(-6)}`;
const checklist = (items = 3) => ({
  title: 'Wäschebestand prüfen',
  description: 'Jedes Regal zählen.',
  reviewRequired: true,
  proofRequired: false,
  compliance: false,
  items: Array.from({ length: items }, (_, index) => ({
    label: `Regal ${index + 1}`,
    kind: index === 0 ? 'NUMBER' : index === 1 ? 'PASS_FAIL' : 'CHECK',
    photoRequired: index === 1,
    target: index === 0 ? 40 : null,
  })),
});

beforeAll(async () => {
  unitA = await createUnit('XTA');
  unitB = await createUnit('XTB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
  anna = await createUser();
  await assignRole(anna, 'EMP', unitA);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await disconnectDb();
});

describe('central and hotel templates (TP-1, TP-2, TP-6)', () => {
  it('the Super Admin makes central ones, a hotel director his hotel’s; an employee neither', async () => {
    const id = newId();
    const made = await createTemplate(await as(admin), id, {
      kind: 'CHECKLIST',
      name: unique('Wochenbestand'),
      use: 'LOCKED',
      content: checklist(),
    });
    expect(made).toMatchObject({ unit: null, use: 'LOCKED', currentVersion: 1, items: 3, shownVersion: 1 });
    expect(made.content.items?.[0]).toEqual({ label: 'Regal 1', kind: 'NUMBER', photoRequired: false, target: 40 });
    // The same id again returns it.
    expect(
      (await createTemplate(await as(admin), id, { kind: 'CHECKLIST', name: made.name, use: 'LOCKED', content: checklist() })).id,
    ).toBe(id);
    const local = await createTemplate(await as(director), newId(), {
      kind: 'TASK',
      name: unique('Seezugang kontrollieren'),
      use: 'LOCAL',
      unitId: unitA,
      content: { title: 'Seezugang kontrollieren', reviewRequired: false, proofRequired: true, compliance: false },
    });
    expect(local).toMatchObject({ unit: { id: unitA }, use: 'LOCAL', items: null });
    expect(
      await answer(createTemplate(await as(director), newId(), { kind: 'TASK', name: 'x', use: 'LOCKED', content: { title: 'x' } })),
    ).toBe('PERMISSION_DENIED');
    expect(
      await answer(
        createTemplate(await as(director), newId(), { kind: 'TASK', name: 'x', use: 'LOCAL', unitId: unitB, content: { title: 'x' } }),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(
      await answer(
        createTemplate(await as(anna), newId(), { kind: 'TASK', name: 'x', use: 'LOCAL', unitId: unitA, content: { title: 'x' } }),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(await answer(listTemplates(await as(anna)))).toBe('PERMISSION_DENIED');
    // The other hotel's director does not see Potsdam's own template, only the central ones.
    const seenB = (await listTemplates(await as(directorB), { q: local.name })).templates;
    expect(seenB).toEqual([]);
    expect(await answer(getTemplate(await as(directorB), local.id))).toBe('NOT_FOUND');
  });

  it('a name once per kind and hotel; incomplete content is refused with its fields; too many items', async () => {
    const name = unique('Brandschutz');
    await createTemplate(await as(admin), newId(), { kind: 'TASK', name, use: 'ADJUSTABLE', content: { title: 'Brandschutz' } });
    expect(
      await answer(
        createTemplate(await as(admin), newId(), { kind: 'TASK', name: ` ${name.toUpperCase()} `, use: 'LOCKED', content: { title: 'x' } }),
      ),
    ).toBe('DUPLICATE');
    // The same name in a hotel is another template.
    expect(
      await answer(
        createTemplate(await as(director), newId(), { kind: 'TASK', name, use: 'LOCAL', unitId: unitA, content: { title: 'x' } }),
      ),
    ).toBe('ok');
    const refused = await createTemplate(await as(admin), newId(), {
      kind: 'CHECKLIST',
      name: unique('Leer'),
      use: 'LOCKED',
      content: { title: 'x', items: [] },
    }).catch((error: AppError) => error);
    expect(refused).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((refused as AppError).details?.[0]?.field).toBe('content.items');
    expect(
      await answer(
        createTemplate(await as(admin), newId(), { kind: 'CHECKLIST', name: unique('Riesig'), use: 'LOCKED', content: checklist(101) }),
      ),
    ).toBe('VALIDATION_ERROR');
  });
});

describe('versions, lock, copies, deactivating (TP-3 to TP-5)', () => {
  it('a content change is a new version; the old one stays as it was and cannot be changed', async () => {
    const made = await createTemplate(await as(admin), newId(), {
      kind: 'CHECKLIST',
      name: unique('Abreise'),
      use: 'LOCKED',
      content: checklist(),
    });
    const changed = await updateTemplate(await as(admin), made.id, {
      version: 1,
      content: { ...checklist(4) },
      note: 'Ein Regal mehr',
    });
    expect(changed).toMatchObject({ currentVersion: 2, items: 4 });
    expect(changed.versions.map((v) => [v.versionNo, v.note])).toEqual([
      [2, 'Ein Regal mehr'],
      [1, null],
    ]);
    expect((await getTemplate(await as(admin), made.id, 1)).content.items).toHaveLength(3);
    // The same content again is no new version; a name change is none either.
    const renamed = await updateTemplate(await as(admin), made.id, {
      version: changed.version,
      name: `${made.name} neu`,
      content: checklist(4),
    });
    expect(renamed.currentVersion).toBe(2);
    expect(await answer(updateTemplate(await as(admin), made.id, { version: 1, name: 'alt' }))).toBe('VERSION_CONFLICT');
    await expect(ownerQuery(owner, `UPDATE template_versions SET change_note = 'x' WHERE template_id = $1`, [made.id])).rejects.toThrow(
      /TEMPLATE_VERSION_LOCKED/,
    );
    // A delete finds nothing to delete (no policy allows it, and the trigger stands behind it).
    await ownerQuery(owner, `DELETE FROM template_versions WHERE template_id = $1`, [made.id]).catch(() => undefined);
    const kept = await ownerQuery<{ n: number }>(owner, `SELECT count(*)::int AS n FROM template_versions WHERE template_id = $1`, [
      made.id,
    ]);
    expect(kept[0]?.n).toBe(2);
  });

  it('a hotel copies an adjustable central template, not a locked one; the copy names its source and is the hotel’s', async () => {
    const locked = await createTemplate(await as(admin), newId(), {
      kind: 'TASK',
      name: unique('Gesperrt'),
      use: 'LOCKED',
      content: { title: 'A' },
    });
    const open = await createTemplate(await as(admin), newId(), {
      kind: 'TASK',
      name: unique('Anpassbar'),
      use: 'ADJUSTABLE',
      content: { title: 'B' },
    });
    expect((await getTemplate(await as(director), open.id)).may).toMatchObject({ edit: false, copy: true, copyTo: [unitA] });
    expect(await answer(copyTemplate(await as(director), locked.id, { newId: newId(), unitId: unitA }))).toBe('TEMPLATE_LOCKED');
    expect(await answer(copyTemplate(await as(director), open.id, { newId: newId(), unitId: unitB }))).toBe('PERMISSION_DENIED');
    const copy = await copyTemplate(await as(director), open.id, { newId: newId(), unitId: unitA, name: `${open.name} Potsdam` });
    expect(copy).toMatchObject({ use: 'LOCAL', unit: { id: unitA }, source: { id: open.id }, currentVersion: 1 });
    expect(copy.content.title).toBe('B');
    // The hotel director cannot change the central template, but his copy.
    expect(await answer(updateTemplate(await as(director), open.id, { version: 1, name: 'x' }))).toBe('PERMISSION_DENIED');
    const changedCopy = await updateTemplate(await as(director), copy.id, { version: copy.version, content: { title: 'B für Potsdam' } });
    expect(changedCopy.currentVersion).toBe(2);
    // Only a central template is locked or adjustable.
    expect(await answer(updateTemplate(await as(director), copy.id, { version: changedCopy.version, use: 'LOCKED' }))).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('deactivated: not offered for new tasks, listed under inactive, reactivated; usable templates are central and the hotel’s', async () => {
    const made = await createTemplate(await as(admin), newId(), {
      kind: 'TASK',
      name: unique('Alt'),
      use: 'LOCKED',
      content: { title: 'Alt' },
    });
    const theirs = await createTemplate(await as(directorB), newId(), {
      kind: 'TASK',
      name: unique('Werder'),
      use: 'LOCAL',
      unitId: unitB,
      content: { title: 'W' },
    });
    let usable = await withScope(systemScope('test'), (tx) => usableTemplates(tx, unitA));
    expect(usable.map((t) => t.id)).toContain(made.id);
    expect(usable.map((t) => t.id)).not.toContain(theirs.id);
    const off = await setTemplateActive(await as(admin), made.id, { version: 1, active: false });
    expect(off.active).toBe(false);
    usable = await withScope(systemScope('test'), (tx) => usableTemplates(tx, unitA));
    expect(usable.map((t) => t.id)).not.toContain(made.id);
    expect((await listTemplates(await as(admin), { status: 'inactive', q: made.name })).templates.map((t) => t.id)).toEqual([made.id]);
    expect(await answer(updateTemplate(await as(admin), made.id, { version: 2, name: 'x' }))).toBe('INVALID_STATE');
    expect((await setTemplateActive(await as(admin), made.id, { version: 2, active: true })).active).toBe(true);
    expect(await answer(setTemplateActive(await as(admin), made.id, { version: 3, active: true }))).toBe('INVALID_STATE');
  });
});
