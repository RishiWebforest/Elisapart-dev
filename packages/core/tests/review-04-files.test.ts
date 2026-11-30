// Review 04, its probes as marked tests (decision 8 of the review, 30 Nov 2026). Each asserts the correct
// behaviour and is marked as an expected failure until its fix; a fix takes the mark off and changes
// nothing else in the test. Report: docs/reviews/2026-11-30-review-04-review-03-fixes-and-build-step-2.md.
// Probes: files, logos, processors.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  buildAuthContext,
  changeProcessor,
  cleanupUploads,
  clearGrantCache,
  createTask,
  disconnectDb,
  fileDetail,
  newId,
  processorDetail,
  saveProcessor,
  updateFile,
  uploadContent,
  type AnnounceInput,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { removeInfected } from '../src/platform/files/infected';
import { createMasterValue, deactivateMasterValue, getMasterValue } from '../src/platform/masterdata/masterdata.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const out = (line: string) => {
  if (process.env.R4_OUT) appendFileSync(process.env.R4_OUT, `${line}\n`);
};
let unit: string;
let admin: string;
let lena: string;
let anna: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) return error.code;
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed = newId()) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);
const png = (seed: number) =>
  sharp({ create: { width: 300, height: 120, channels: 3, background: { r: seed % 255, g: 90, b: 140 } } })
    .png()
    .toBuffer();
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Probe ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
async function put(userId: string, target: AnnounceInput['target'], bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
    ...extra,
  });
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}

beforeAll(async () => {
  unit = await createUnit('ZQE');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZQZ', 'CENTRAL');
  admin = await createUser();
  await assignRole(admin, 'SA');
  lena = await createUser();
  await assignRole(lena, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('files probes', () => {
  it('P9 a processor whose agreement is removed as infected', async () => {
    const id = newId();
    await saveProcessor(await as(admin), id, {
      name: `Probe Dienst ${newId().slice(-6)}`,
      kind: 'transcription',
      purpose: 'x',
      dataCategories: 'y',
    } as never);
    const agreement = await put(admin, { recordType: 'Processor', recordId: id, purpose: 'agreement' } as never, pdf(), 'agreement.pdf', {
      onDuplicate: undefined,
    });
    await put(admin, { recordType: 'Processor', recordId: id, purpose: 'privacy' } as never, pdf(), 'privacy.pdf', {
      onDuplicate: undefined,
    });
    let detail = await processorDetail(await as(admin), id);
    detail = await changeProcessor(await as(admin), id, { version: detail.version, agreementSignedOn: '2026-11-12' } as never);
    // Changed with the fix (PR-2 as corrected): a document counts once its virus check is done, so the
    // service is not "documented" while the two uploads wait for theirs. The probe's question stays: after
    // the agreement is removed as infected, the service must not count it.
    if (detail.state !== 'DOCUMENTATION_MISSING') throw new Error(`setup: state ${detail.state}`);
    const blob = await system((tx) =>
      tx.fileVersion.findFirstOrThrow({
        where: { fileId: agreement.id },
        select: { blob: { select: { id: true, unitId: true, storageKey: true, scanStatus: true } } },
      }),
    );
    if (blob.blob.scanStatus !== 'PENDING') throw new Error(`setup: scan status ${blob.blob.scanStatus}`);
    await removeInfected(blob.blob, 'EICAR-Test', new Date());
    const after = await processorDetail(await as(admin), id);
    const obs = `state=${after.state} documents=${JSON.stringify(after.documents)} missing=${JSON.stringify(after.missing)}`;
    out(`P9 ${obs}`);
    expect(after.state, `P9 ${obs}`).not.toBe('DOCUMENTED');
    expect(after.documents.agreement, `P9 ${obs}`).toBe(false);
    expect(after.missing, `P9 ${obs}`).toContain('agreement');
  });

  it('P16 link the existing file as the dark logo', async () => {
    const bytes = await png(7);
    const light = await put(admin, { recordType: 'Unit', recordId: unit, purpose: 'logo' }, bytes, 'logo.png');
    const ctx = await as(admin);
    const result = await announceUpload(ctx, newId(), {
      fileName: 'logo.png',
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { recordType: 'Unit', recordId: unit, purpose: 'logo-dark' },
      onDuplicate: 'link',
    });
    const branding = await ownerQuery<{ logo_file_id: string | null; logo_dark_file_id: string | null }>(
      owner,
      'SELECT logo_file_id, logo_dark_file_id FROM unit_brandings WHERE unit_id = $1',
      [unit],
    );
    const links = await ownerQuery<{ purpose: string }>(
      owner,
      `SELECT purpose FROM file_links WHERE file_id = $1 AND unlinked_at IS NULL ORDER BY purpose`,
      [light.id],
    );
    const obs = `announce=${result.status} lightFile=${light.id === branding[0]?.logo_file_id ? 'set' : branding[0]?.logo_file_id} darkFile=${branding[0]?.logo_dark_file_id === light.id ? 'set(same file)' : branding[0]?.logo_dark_file_id} links=${links.map((l) => l.purpose).join(',')}`;
    out(`P16 ${obs}`);
    expect(branding[0]?.logo_file_id, `control ${obs}`).toBe(light.id);
    // Changed with the fix (rule X-20, decision 7): a place with one file is never offered another record's
    // file, so the announcement asks for the content ("ready") and the light logo's file is linked nowhere
    // else. The probe expected the shared file to be set as the dark logo; a file of its own is set instead
    // (rule-file-paths.test.ts, "the same picture as light and as dark logo").
    expect(result.status, `P16 ${obs}`).toBe('ready');
    expect(
      links.map((link) => link.purpose),
      `P16 ${obs}`,
    ).toEqual(['logo']);
    expect(branding[0]?.logo_dark_file_id ?? null, `P16 ${obs}`).toBeNull();
  });

  // KNOWN-ISSUE: review 04, F-20 (probe P17); fixed in the fix round for review 04.
  it.fails('P17 a title change on a file whose document type was deactivated', async () => {
    const type = await createMasterValue(await as(admin), newId(), { listKey: 'document-type', label: `Probe Typ ${newId().slice(-6)}` });
    const made = await createTask(await as(lena), newId(), task());
    const file = await put(anna, { recordType: 'Task', recordId: made.id }, pdf(), 'probe.pdf', { documentTypeId: type.id });
    const detail = await fileDetail(await as(anna), file.id);
    // Control: a title change while the type is active.
    const control = await answer(
      updateFile(await as(anna), file.id, {
        version: detail.version,
        title: 'Titel 1',
        documentTypeId: detail.documentType?.id ?? null,
        validUntil: detail.validUntil ?? null,
      } as never),
    );
    const fresh = await getMasterValue(await as(admin), type.id);
    await deactivateMasterValue(await as(admin), type.id, { version: fresh.version });
    const again = await fileDetail(await as(anna), file.id);
    const result = await answer(
      updateFile(await as(anna), file.id, {
        version: again.version,
        title: 'Titel 2',
        documentTypeId: again.documentType?.id ?? null,
        validUntil: again.validUntil ?? null,
      } as never),
    );
    const obs = `fileType=${detail.documentType?.id === type.id ? 'probe type' : detail.documentType?.id} control(active)=${control} afterDeactivation=${result}`;
    out(`P17 ${obs}`);
    expect(control, `control ${obs}`).toBe('ok');
    expect(result, `P17 ${obs}`).toBe('ok');
  });

  it('P18 announce an upload again after it expired', async () => {
    const made = await createTask(await as(lena), newId(), task());
    const ctx = await as(anna);
    const id = newId();
    const bytes = pdf();
    const input = { fileName: 'spät.pdf', sizeBytes: bytes.length, sha256: sha(bytes), target: { recordType: 'Task', recordId: made.id } };
    await announceUpload(ctx, id, input);
    const cleaned = await cleanupUploads(new Date(Date.now() + 2 * 3_600_000));
    const session = await ownerQuery<{ status: string }>(owner, 'SELECT status::text FROM upload_sessions WHERE id = $1', [id]);
    const result = await answer(announceUpload(await as(anna), id, input));
    const obs = `cleanup=${JSON.stringify(cleaned)} session=${session[0]?.status} announceAgain=${result}`;
    out(`P18 ${obs}`);
    expect(session[0]?.status, `setup ${obs}`).toBe('EXPIRED');
    expect(result.startsWith('non-app-error'), `P18 ${obs}`).toBe(false);
  });
});
