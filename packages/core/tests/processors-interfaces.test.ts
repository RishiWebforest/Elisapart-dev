// Slice 2h part 2: the processor register (PR-1 to PR-6) and the interfaces (IF-1 to IF-8).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  buildAuthContext,
  changeInterface,
  changeProcessor,
  checkInterfaceNow,
  checkInterfaces,
  clearGrantCache,
  disconnectDb,
  INTERFACES,
  interfaceDetail,
  listInterfaces,
  listProcessors,
  newId,
  processorDetail,
  saveProcessor,
  uploadContent,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const pdf = (seed = newId()) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

let unit: string;
let admin: string;
let director: string;

/** A document on a service, as the page uploads it. */
async function addDocument(processorId: string, purpose: 'agreement' | 'privacy') {
  const ctx = await as(admin);
  const bytes = pdf();
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName: `${purpose}.pdf`,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: { recordType: 'Processor', recordId: processorId, purpose },
  });
  if (announced.status !== 'ready') throw new Error(`upload not ready: ${announced.status}`);
  const tile = await uploadContent(ctx, id, bytes);
  // PR-2 as corrected by review 04: a document counts once its virus check is done.
  await scanUploads();
  return tile;
}

const service = (name: string) => ({
  name,
  kind: 'transcription',
  purpose: 'Protokolle aus Besprechungen',
  dataCategories: 'Sprache und Namen der Teilnehmenden',
});

beforeAll(async () => {
  unit = await createUnit('PIA');
  // The register's documents are Central's files: one Central unit exists in every installation.
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('PIZ', 'CENTRAL');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('the processor register (PR-1 to PR-6)', () => {
  it('starts with the three core services; a new service is documented only with both documents and the date', async () => {
    const list = await listProcessors(await as(admin));
    expect(
      list
        .filter((row) => row.core)
        .map((row) => row.kind)
        .sort(),
    ).toEqual(['email', 'hosting', 'push']);
    expect(list.find((row) => row.kind === 'hosting')).toMatchObject({ state: 'DOCUMENTATION_MISSING', usedBy: ['file-storage'] });
    expect(await answer(listProcessors(await as(director)))).toBe('PERMISSION_DENIED');

    const name = `Transkription ${newId().slice(-6)}`;
    const id = newId();
    const made = await saveProcessor(await as(admin), id, service(name));
    expect(made).toMatchObject({ state: 'DOCUMENTATION_MISSING', missing: ['agreement', 'agreementDate', 'privacy'], core: false });
    // The same id again returns it; the same name again is a duplicate.
    expect((await saveProcessor(await as(admin), id, service('x'))).name).toBe(name);
    expect(await answer(saveProcessor(await as(admin), newId(), service(name.toUpperCase())))).toBe('DUPLICATE');
    expect(await answer(saveProcessor(await as(admin), newId(), { ...service('y'), kind: 'spaceship' }))).toBe('VALIDATION_ERROR');
    expect(await answer(saveProcessor(await as(director), newId(), service('z')))).toBe('PERMISSION_DENIED');
    // Same moment: "Add" sent twice is one service, and neither answer is an error.
    const twice = newId();
    const pair = await Promise.all([
      saveProcessor(await as(admin), twice, service(`Doppelt ${twice.slice(-6)}`)),
      saveProcessor(await as(admin), twice, service(`Doppelt ${twice.slice(-6)}`)),
    ]);
    expect(pair.map((row) => row.id)).toEqual([twice, twice]);

    await addDocument(id, 'agreement');
    expect((await processorDetail(await as(admin), id)).missing).toEqual(['agreementDate', 'privacy']);
    await addDocument(id, 'privacy');
    let detail = await processorDetail(await as(admin), id);
    expect(detail).toMatchObject({
      state: 'DOCUMENTATION_MISSING',
      documents: { agreement: true, privacy: true },
      missing: ['agreementDate'],
    });
    expect(await answer(changeProcessor(await as(admin), id, { version: detail.version + 5, agreementSignedOn: '2026-11-12' }))).toBe(
      'VERSION_CONFLICT',
    );
    detail = await changeProcessor(await as(admin), id, {
      version: detail.version,
      agreementSignedOn: '2026-11-12',
      provider: 'Beispiel GmbH',
      location: 'Frankfurt',
    });
    expect(detail).toMatchObject({ state: 'DOCUMENTED', missing: [], provider: 'Beispiel GmbH' });
    // A hotel director reads nothing of it, the documents included.
    expect(await answer(processorDetail(await as(director), id))).toBe('PERMISSION_DENIED');
  });

  it('a service an active interface uses cannot be retired; a core service never; a free one is retired and kept', async () => {
    const hosting = (await listProcessors(await as(admin))).find((row) => row.kind === 'hosting');
    expect(await answer(changeProcessor(await as(admin), hosting?.id ?? '', { version: hosting?.version ?? 1, retired: true }))).toBe(
      'PROCESSOR_IN_USE',
    );
    const id = newId();
    const made = await saveProcessor(await as(admin), id, service(`Frei ${newId().slice(-6)}`));
    const retired = await changeProcessor(await as(admin), id, { version: made.version, retired: true });
    expect(retired.state).toBe('RETIRED');
    expect((await listProcessors(await as(admin))).some((row) => row.id === id)).toBe(true);
    expect((await changeProcessor(await as(admin), id, { version: retired.version, retired: false })).state).toBe('DOCUMENTATION_MISSING');
  });
});

describe('interfaces (IF-1 to IF-8)', () => {
  it('the built services exist after deploy and are checked; a hotel director sees the list and changes nothing', async () => {
    const result = await checkInterfaces({ force: true });
    expect(result.checked).toBeGreaterThanOrEqual(INTERFACES.length);
    const list = await listInterfaces(await as(admin));
    expect(list.map((row) => row.key)).toEqual(expect.arrayContaining(['email', 'push', 'file-storage', 'virus-scan']));
    const storage = list.find((row) => row.key === 'file-storage');
    expect(storage).toMatchObject({ state: 'ACTIVE', core: true, runsAs: 'memory', unit: null, may: { check: true, change: false } });
    expect(storage?.processor).toMatchObject({ state: 'DOCUMENTATION_MISSING' });
    expect(storage?.lastSuccessAt).not.toBeNull();

    const seen = await listInterfaces(await as(director));
    expect(seen.find((row) => row.key === 'email')).toMatchObject({ may: { check: false, change: false }, processor: null });
    expect(await answer(checkInterfaceNow(await as(director), storage?.id ?? ''))).toBe('PERMISSION_DENIED');
    expect(await answer(changeInterface(await as(admin), storage?.id ?? '', { version: storage?.version ?? 1, active: false }))).toBe(
      'INTERFACE_CORE',
    );
  });

  it('a failing check turns to error after the set number of failures and tells once; again when it works', async () => {
    const email = (await listInterfaces(await as(admin))).find((row) => row.key === 'email');
    const id = email?.id ?? '';
    const told = async (event: string) =>
      Number(
        (
          await ownerQuery<{ n: string }>(
            pool,
            `SELECT count(*) AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = $2`,
            [id, event],
          )
        )[0]?.n,
      );
    const before = { outage: await told('interfaces.outage'), restored: await told('interfaces.restored') };
    const down = {
      email: async () => ({
        ok: false,
        runsAs: 'ses',
        message: 'Connection to "smtp.example.test" for anna@example.test timed out after 3000 ms',
      }),
    };
    await checkInterfaces({ force: true, checks: down });
    let view = await interfaceDetail(await as(admin), id);
    expect(view).toMatchObject({ state: 'ERROR', failuresInARow: 1, outageSince: null });
    // The reason is kept without what could name a person or a host.
    expect(view.lastError).toBe('Connection to "…" for <e-mail> timed out after # ms');
    expect(await told('interfaces.outage')).toBe(before.outage);
    await checkInterfaces({ force: true, checks: down });
    await checkInterfaces({ force: true, checks: down });
    view = await interfaceDetail(await as(admin), id);
    expect(view.failuresInARow).toBe(3);
    expect(view.outageSince).not.toBeNull();
    expect(await told('interfaces.outage')).toBe(before.outage + 1);
    // Works again: active, told once.
    view = await checkInterfaceNow(await as(admin), id, { email: async () => ({ ok: true, runsAs: 'memory' }) });
    expect(view).toMatchObject({ state: 'ACTIVE', failuresInARow: 0, outageSince: null });
    expect(await told('interfaces.restored')).toBe(before.restored + 1);
  });

  it('an interface that sends personal data is switched on only with a documented processor: in the service and in the database', async () => {
    const processorId = newId();
    await saveProcessor(await as(admin), processorId, service(`Dienst ${newId().slice(-6)}`));
    const id = newId();
    const key = `test-${newId().slice(-8)}`;
    // An optional interface of a later module, as its deploy would write it: switched off.
    await ownerQuery(
      pool,
      `INSERT INTO interface_connections (id, interface_key, active, core, sends_personal_data, processor_id) VALUES ($1, $2, false, false, true, $3)`,
      [id, key, processorId],
    );
    let view = await interfaceDetail(await as(admin), id);
    expect(view).toMatchObject({ state: 'INACTIVE', core: false, may: { change: true } });
    expect(await answer(changeInterface(await as(admin), id, { version: view.version, active: true }))).toBe('PROCESSOR_NOT_DOCUMENTED');
    // The database refuses it too, whoever asks.
    await expect(ownerQuery(pool, `UPDATE interface_connections SET active = true WHERE id = $1`, [id])).rejects.toThrow(
      /PROCESSOR_NOT_DOCUMENTED/,
    );

    await addDocument(processorId, 'agreement');
    await addDocument(processorId, 'privacy');
    const processor = await processorDetail(await as(admin), processorId);
    await changeProcessor(await as(admin), processorId, { version: processor.version, agreementSignedOn: '2026-11-20' });
    view = await changeInterface(await as(admin), id, { version: view.version, active: true });
    expect(view).toMatchObject({ active: true, state: 'UNKNOWN' });
    view = await changeInterface(await as(admin), id, { version: view.version, mode: 'MANUAL' });
    expect(view.state).toBe('MANUAL');
    expect(await answer(changeInterface(await as(admin), id, { version: view.version - 1, mode: 'AUTOMATIC' }))).toBe('VERSION_CONFLICT');
    // Its service is in use now: it cannot be retired.
    const used = await processorDetail(await as(admin), processorId);
    expect(used.usedBy).toEqual([key]);
    expect(await answer(changeProcessor(await as(admin), processorId, { version: used.version, retired: true }))).toBe('PROCESSOR_IN_USE');

    // IF-9: "Check now" is for an interface that is switched on and runs by itself: not on this manual one.
    const working = { [key]: async () => ({ ok: true, runsAs: 'memory' }) };
    expect(await answer(checkInterfaceNow(await as(admin), id, working))).toBe('INVALID_STATE');
    view = await changeInterface(await as(admin), id, { version: view.version, mode: 'AUTOMATIC' });
    // Same moment: a check and a switch to manual at once both get a declared answer (the check runs, or
    // it finds the interface manual already) and leave one consistent row.
    const [checked, switched] = await Promise.all([
      answer(checkInterfaceNow(await as(admin), id, working)),
      changeInterface(await as(admin), id, { version: view.version, mode: 'MANUAL' }),
    ]);
    expect(['ok', 'INVALID_STATE']).toContain(checked);
    expect(switched.mode).toBe('MANUAL');
    view = await interfaceDetail(await as(admin), id);
    expect(view).toMatchObject({ mode: 'MANUAL', active: true, version: switched.version, state: 'MANUAL' });
    view = await changeInterface(await as(admin), id, { version: view.version, mode: 'AUTOMATIC' });
    // Two switches at once with the same version: one is kept, the other is told to reload.
    const answers = await Promise.all([
      answer(changeInterface(await as(admin), id, { version: view.version, mode: 'MANUAL' })),
      answer(changeInterface(await as(admin), id, { version: view.version, active: false })),
    ]);
    expect(answers.sort()).toEqual(['VERSION_CONFLICT', 'ok']);
    // Two failing checks at once at the edge of an outage tell once.
    await ownerQuery(
      pool,
      `UPDATE interface_connections SET active = true, mode = 'AUTOMATIC', health = 'ERROR', consecutive_failures = 1, outage_notified_at = NULL WHERE id = $1`,
      [id],
    );
    const down = { [key]: async () => ({ ok: false, runsAs: 'memory', message: 'timeout' }) };
    await Promise.all([checkInterfaceNow(await as(admin), id, down), checkInterfaceNow(await as(admin), id, down)]);
    const told = await ownerQuery<{ n: string }>(
      pool,
      `SELECT count(*) AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = 'interfaces.outage'`,
      [id],
    );
    expect(Number(told[0]?.n)).toBe(1);
    expect((await interfaceDetail(await as(admin), id)).failuresInARow).toBe(3);
  });
});
