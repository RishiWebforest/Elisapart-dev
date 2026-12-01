// Review 05, probes of part A (docs/reviews/2026-12-01-review-05-review-04-fixes-and-build-steps-3-4.md, appendix):
// each probe states the correct behaviour and is marked as an expected failure until its fix (decision 12).
// Review 05, temporary probes A1 to A5 (not product tests). Each asserts the CORRECT behaviour, so it fails
// when the suspected defect exists. Each prints one observation line (P-number prefix) and checks a control
// first ("control ..."), so a failed set-up is not mistaken for the defect.
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  buildAuthContext,
  changeBank,
  changeSalary,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  createTask,
  disconnectDb,
  exportContent,
  fileDetail,
  getEmployee,
  grantRight,
  myDocuments,
  myEmployeeRecord,
  newId,
  openVersion,
  personnelDocument,
  recordFiles,
  removeFromRecord,
  requestPersonExport,
  revealBank,
  searchAudit,
  setUnitDepartment,
  startRepresentation,
  updateOwnContact,
  updatePersonnelDocument,
  uploadContent,
  addAssignment,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery, runExports, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

// The runner hides console output of tests that pass; the observation of a probe that passes must show too.
const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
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
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const png = (seed: number) =>
  sharp({ create: { width: 300, height: 120, channels: 3, background: { r: seed % 255, g: 33, b: 77 } } })
    .png()
    .toBuffer();
const fresh = { stepUpAt: new Date() };
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());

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
  if (announced.status !== 'ready') throw new Error(`setup: upload ${fileName} answered ${announced.status}`);
  return uploadContent(ctx, id, bytes);
}

let unitA: string; // ZRL: home hotel of the probes' people
let unitB: string; // ZRM: the further hotel (A1)
let unitC: string; // ZRN: an unrelated hotel (A1 variant)
let unitR: string; // ZRP: the representation hotel (A2)
let depA: string;
let depB: string;
let depR: string;
let functionId: string;
let superAdmin: string;
let directorA: string; // LA in A, no extra rights
let employeeUser: string; // T: EMP in A
const types: Record<string, string> = {};
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZR5-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Person ${counter}`,
  email: `zr5-${newId()}@example.test`,
  phone: '+49 331 555 9000',
  entryDate: dayFromToday(-100),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: dayFromToday(20),
    reason: 'Review 05 probe',
  });
  clearGrantCache();
}
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
async function department(unitId: string, letter: string) {
  const made = await createDepartment(await sa(), newId(), {
    code: `${letter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung ${letter} ${tag}`,
  });
  return (await setUnitDepartment(await sa(), unitId, made.id, true)).inUnit?.unitDepartmentId as string;
}
/** Uploads a PDF into a personnel document as this reader. */
async function uploadInto(userId: string, documentId: string, bytes: Buffer, fileName: string) {
  const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: documentId }, select: { documentTypeId: true } }));
  return put(userId, { recordType: 'PersonnelDocument', recordId: documentId, purpose: 'file' }, bytes, fileName, {
    documentTypeId: row.documentTypeId,
  });
}
async function documentFor(
  userId: string,
  employeeId: string,
  type: string,
  visibility: 'INTERNAL' | 'EMPLOYEE_VISIBLE',
  bytes: Buffer,
  name: string,
) {
  const id = newId();
  await createPersonnelDocument(await as(userId), employeeId, id, { documentTypeId: types[type] as string, visibility });
  const file = await uploadInto(userId, id, bytes, name);
  return { id, fileId: file.id, linkId: file.linkId };
}
async function currentUploader(fileId: string) {
  const rows = await ownerQuery<{ uploaded_by_id: string | null; version_no: number }>(
    pool,
    `SELECT v.uploaded_by_id, v.version_no FROM files f JOIN file_versions v ON v.id = f.current_version_id WHERE f.id = $1`,
    [fileId],
  );
  return rows[0];
}
async function announceVersion(userId: string, fileId: string, bytes: Buffer, fileName: string) {
  const ctx = await as(userId);
  const id = newId();
  try {
    const result = await announceUpload(ctx, id, {
      fileName,
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { fileId },
      onDuplicate: 'new',
    });
    if (result.status !== 'ready') return { announce: result.status, upload: 'not sent' };
    const upload = await answer(uploadContent(ctx, id, bytes));
    return { announce: 'ready', upload };
  } catch (error) {
    return { announce: code(error), upload: 'not sent' };
  }
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZRL');
  unitB = await createUnit('ZRM');
  unitC = await createUnit('ZRN');
  unitR = await createUnit('ZRP');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZRZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  employeeUser = await createUser();
  await assignRole(employeeUser, 'EMP', unitA);
  clearGrantCache();
  depA = await department(unitA, 'A');
  depB = await department(unitB, 'B');
  depR = await department(unitR, 'R');
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
  if (!types.abmahnung || !types['personalunterlage-sonstige']) throw new Error('setup: personnel types missing');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── A1 ───────────────────────────────────────────────────────────────────

describe('A1 salary and bank details through a right held in the wrong hotel', () => {
  let employeeId: string;
  const holder = `Inhaber ${tag}`;
  const cents = 312_345;
  beforeAll(async () => {
    const made = await createEmployee(await sa(), newId(), person());
    employeeId = made.id;
    await addAssignment(await sa(), employeeId, newId(), {
      unitId: unitB,
      unitDepartmentId: depB,
      functionValueId: functionId,
      effectiveFrom: today(),
    });
    await changeSalary(await sa(), employeeId, newId(), { effectiveFrom: made.entryDate, monthlyGrossCents: cents });
    await changeBank(await sa(), employeeId, newId(), { accountHolder: holder, iban: 'DE89 3704 0044 0532 0130 00' });
    const seen = await getEmployee(await sa(), employeeId);
    if (seen.assignments.length !== 2 || seen.salary.current?.monthlyGrossCents !== cents)
      throw new Error('setup: employee with two hotels');
  });

  const observe = async (userId: string) => {
    const detail = await getEmployee(await as(userId), employeeId);
    const reveal = await answer(revealBank(await as(userId), employeeId));
    const home = detail.assignments.some((row) => row.isHome);
    return {
      line: `homeShown=${home} assignments=${detail.assignments.map((row) => (row.unitId === unitA ? 'A' : row.unitId === unitB ? 'B' : row.unitId)).join(',')} salary.current=${JSON.stringify(detail.salary.current)} hiddenText=${JSON.stringify(detail.salary.hiddenText)} bank.holder=${JSON.stringify(detail.bank?.holder ?? null)} may.revealBank=${detail.may.revealBank} revealBank=${reveal}`,
      salary: detail.salary.current,
      holder: detail.bank?.holder ?? null,
      reveal,
    };
  };

  // KNOWN-ISSUE: review 05, F-01 (probe A1); the fix takes this mark off.

  it.fails('A1 rights held in hotel B (the further hotel), director of B', async () => {
    const reader = await createUser();
    await assignRole(reader, 'LA', unitB);
    clearGrantCache();
    const profile = (await as(reader)).grants.units.get(unitB);
    const laHolds = `LA profile holds salary_view=${Boolean(profile?.get('hr.salary_view'))} bank_view=${Boolean(profile?.get('hr.bank_view'))}`;
    await grant(reader, 'hr.salary_view', unitB);
    await grant(reader, 'hr.bank_view', unitB);
    // Controls: a director of A without the rights; a director of A with them.
    const plainA = await observe(directorA);
    const withRightsA = await createUser();
    await assignRole(withRightsA, 'LA', unitA);
    clearGrantCache();
    await grant(withRightsA, 'hr.salary_view', unitA);
    await grant(withRightsA, 'hr.bank_view', unitA);
    const richA = await observe(withRightsA);
    const probe = await observe(reader);
    const obs = `${laHolds} | control LA-A plain: ${plainA.line} | control LA-A with rights: ${richA.line} | probe LA-B with rights in B: ${probe.line}`;
    out(`A1 ${obs}`);
    expect(
      plainA.salary === null && plainA.holder === null && plainA.reveal === 'PERMISSION_DENIED',
      `control (A without rights) ${obs}`,
    ).toBe(true);
    expect(
      richA.salary?.monthlyGrossCents === cents && richA.holder === holder && richA.reveal === 'ok',
      `control (A with rights) ${obs}`,
    ).toBe(true);
    expect({ salary: probe.salary, holder: probe.holder, reveal: probe.reveal }, `A1 ${obs}`).toEqual({
      salary: null,
      holder: null,
      reveal: 'PERMISSION_DENIED',
    });
  });

  // KNOWN-ISSUE: review 05, F-01 (probe A1-variant); the fix takes this mark off.

  it.fails('A1-variant rights held only in unrelated hotel C, director of B', async () => {
    const reader = await createUser();
    await assignRole(reader, 'LA', unitB);
    clearGrantCache();
    await grant(reader, 'hr.salary_view', unitC);
    await grant(reader, 'hr.bank_view', unitC);
    const plainB = await createUser();
    await assignRole(plainB, 'LA', unitB);
    clearGrantCache();
    const control = await observe(plainB);
    const probe = await observe(reader);
    const obs = `control LA-B no rights: ${control.line} | probe LA-B with rights in C: ${probe.line}`;
    out(`A1v ${obs}`);
    expect(control.salary === null && control.holder === null && control.reveal === 'PERMISSION_DENIED', `control ${obs}`).toBe(true);
    expect({ salary: probe.salary, holder: probe.holder, reveal: probe.reveal }, `A1-variant ${obs}`).toEqual({
      salary: null,
      holder: null,
      reveal: 'PERMISSION_DENIED',
    });
  });
});

// ── A2 ───────────────────────────────────────────────────────────────────

describe('A2 a substitute receives the audit search', () => {
  // KNOWN-ISSUE: review 05, F-08 (probe A2); the fix takes this mark off.
  it.fails('A2 the substitute of a hotel director searches the audit log of the hotel', async () => {
    const directorR = await createUser();
    await assignRole(directorR, 'LA', unitR);
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unitR);
    clearGrantCache();
    const principalEmployee = await createEmployee(await sa(), newId(), person({ unitId: unitR, unitDepartmentId: depR }));
    await link(directorR, principalEmployee.id);
    const before = await as(substitute);
    const beforeKeys = new Set(before.grants.units.get(unitR)?.keys() ?? []);
    const control = await answer(searchAudit(before, { unit: unitR, module: 'hr' }));

    const representationId = newId();
    await startRepresentation(await sa(), representationId, {
      employeeId: principalEmployee.id,
      substituteUserId: substitute,
      startsAt: new Date().toISOString(),
      endsAt: null,
    });
    clearGrantCache();
    const during = await as(substitute);
    const gained = [...(during.grants.units.get(unitR)?.entries() ?? [])]
      .filter(([key]) => !beforeKeys.has(key))
      .map(([key]) => key)
      .sort();
    if (!gained.length) throw new Error('setup: the representation gave the substitute nothing');

    // Employee master data changes in the hotel while it runs.
    const other = await createEmployee(await sa(), newId(), person({ unitId: unitR, unitDepartmentId: depR }));
    await changeSalary(await sa(), other.id, newId(), { effectiveFrom: other.entryDate, monthlyGrossCents: 287_654 });
    const own = await createUser();
    await assignRole(own, 'EMP', unitR);
    await link(own, other.id);
    const mine = await myEmployeeRecord(await as(own));
    await updateOwnContact(await as(own), {
      version: mine?.version ?? 0,
      phone: '+49 160 5550001',
      addressStreet: 'Probeweg 5',
      addressPostalCode: '14469',
      addressCity: 'Potsdam',
    });

    clearGrantCache();
    let result: string;
    let employeeEntries: string[] = [];
    try {
      const page = await searchAudit(await as(substitute), { unit: unitR, module: 'hr' });
      employeeEntries = page.entries
        .filter((entry) => entry.rootType === 'Employee')
        .map(
          (entry) =>
            `${entry.action}:${entry.changes.map((c) => `${c.field}${(c as { hidden?: boolean }).hidden ? '(hidden)' : `=${JSON.stringify((c as { new?: unknown }).new)}`}`).join('|')}`,
        );
      result = `ok, ${page.entries.length} entries, ${employeeEntries.length} about employees`;
    } catch (error) {
      result = code(error);
    }
    const obs = `controlBefore=${control} gainedThroughRepresentation=[${gained.join(',')}] searchDuring=${result} employeeEntries=${JSON.stringify(employeeEntries.slice(0, 8))}`;
    out(`A2 ${obs}`);
    expect(control, `control (before the representation) ${obs}`).toBe('PERMISSION_DENIED');
    expect(result === 'PERMISSION_DENIED' || employeeEntries.length === 0, `A2 ${obs}`).toBe(true);
  });
});

// ── A3 ───────────────────────────────────────────────────────────────────

describe('A3 "use the existing file" moves a personnel document onto a task', () => {
  const state: {
    docId?: string;
    fileId?: string;
    taskId?: string;
    linked?: boolean;
    controlOpen?: string;
    controlVersion?: string;
    logoFileId?: string;
    logoTaskId?: string;
    logoControl?: string;
  } = {};
  const content = pdf(`Intern ${tag}`);

  beforeAll(async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentFor(superAdmin, employee.id, 'personalunterlage-sonstige', 'INTERNAL', content, `Intern-${tag}.pdf`);
    state.docId = doc.id;
    state.fileId = doc.fileId;
    const task = await createTask(await as(directorA), newId(), {
      unitId: unitA,
      title: `Probe A3 ${tag}`,
      description: null,
      assigneeUserId: employeeUser,
      dueOn: dayFromToday(3),
    });
    state.taskId = task.id;
    await scanUploads();
    // Controls before anything is linked.
    state.controlOpen = await answer(fileDetail(await as(employeeUser), doc.fileId));
    const tried = await announceVersion(employeeUser, doc.fileId, pdf('vorher'), 'vorher.pdf');
    state.controlVersion = `${tried.announce}/${tried.upload}`;
  });

  // KNOWN-ISSUE: review 05, F-02 (probe A3a); the fix takes this mark off.

  it.fails('A3a the personnel document file is offered and linked to a task', async () => {
    const ctx = await sa();
    const target = { recordType: 'Task', recordId: state.taskId as string };
    const ask = await announceUpload(ctx, newId(), {
      fileName: 'Kopie.pdf',
      sizeBytes: content.length,
      sha256: sha(content),
      target,
      onDuplicate: 'ask',
    });
    const offered = ask.status === 'duplicate' && ask.duplicate.fileId === state.fileId;
    const linkResult = await announceUpload(ctx, newId(), {
      fileName: 'Kopie.pdf',
      sizeBytes: content.length,
      sha256: sha(content),
      target,
      onDuplicate: 'link',
    });
    state.linked = linkResult.status === 'linked' && linkResult.file.id === state.fileId;
    const links = await ownerQuery<{ entity_type: string }>(
      pool,
      `SELECT entity_type FROM file_links WHERE file_id = $1 AND unlinked_at IS NULL ORDER BY linked_at`,
      [state.fileId],
    );
    const obs = `ask=${ask.status}${ask.status === 'duplicate' ? `(fileId is personnel file: ${offered}, records=${JSON.stringify(ask.duplicate.records)})` : ''} link=${linkResult.status}${linkResult.status === 'linked' ? `(is personnel file: ${state.linked})` : ''} fileOnRecords=${links.map((l) => l.entity_type).join(',')} control(T opens file before)=${state.controlOpen}`;
    out(`A3a ${obs}`);
    expect(state.controlOpen, `control ${obs}`).toBe('NOT_FOUND');
    expect({ offered, linked: state.linked }, `A3a ${obs}`).toEqual({ offered: false, linked: false });
  });

  // KNOWN-ISSUE: review 05, F-02 (probe A3b); the fix takes this mark off.

  it.fails('A3b the task assignee reads the personnel document file', async () => {
    const t = await as(employeeUser);
    const tiles = (await recordFiles(t, 'Task', state.taskId as string)).files.map((f) => f.id);
    const onTask = tiles.includes(state.fileId as string);
    await scanUploads();
    const detail = await answer(fileDetail(await as(employeeUser), state.fileId as string));
    const download = await answer(openVersion(await as(employeeUser), state.fileId as string));
    const obs = `linkedInA3a=${state.linked} taskTilesShowFile=${onTask} fileDetail=${detail} openVersion(download)=${download} control(T opens file before)=${state.controlOpen}`;
    out(`A3b ${obs}`);
    expect(state.controlOpen, `control ${obs}`).toBe('NOT_FOUND');
    expect({ onTask, detail, download }, `A3b ${obs}`).toEqual({ onTask: false, detail: 'NOT_FOUND', download: 'NOT_FOUND' });
  });

  // KNOWN-ISSUE: review 05, F-02 (probe A3c); the fix takes this mark off.

  it.fails('A3c the task assignee adds a new version to the personnel document file', async () => {
    const tried = await announceVersion(employeeUser, state.fileId as string, pdf(`von T ${tag}`), 'von-T.pdf');
    const current = await currentUploader(state.fileId as string);
    const view = await personnelDocument(await sa(), state.docId as string);
    const obs = `linkedInA3a=${state.linked} announce=${tried.announce} upload=${tried.upload} personnelFile.currentVersion=v${current?.version_no} uploadedByT=${current?.uploaded_by_id === employeeUser} personnelDocView.file.versionNo=${view.file?.versionNo} control(T new version before link)=${state.controlVersion}`;
    out(`A3c ${obs}`);
    expect(state.controlVersion?.startsWith('ready'), `control ${obs}`).toBe(false);
    expect(tried.announce, `A3c ${obs}`).not.toBe('ready');
    expect(current?.uploaded_by_id, `A3c ${obs}`).not.toBe(employeeUser);
  });

  // KNOWN-ISSUE: review 05, F-02 (probe A3-logo); the fix takes this mark off.

  it.fails('A3-logo the hotel logo linked onto a task, then replaced by the assignee', async () => {
    const logoBytes = await png(41);
    const logo = await put(superAdmin, { recordType: 'Unit', recordId: unitA, purpose: 'logo' }, logoBytes, 'logo.png');
    state.logoFileId = logo.id;
    await scanUploads();
    const control = await announceVersion(employeeUser, logo.id, await png(42), 'vorher.png');
    const task = await createTask(await as(directorA), newId(), {
      unitId: unitA,
      title: `Probe A3 Logo ${tag}`,
      description: null,
      assigneeUserId: employeeUser,
      dueOn: dayFromToday(3),
    });
    const ctx = await sa();
    const target = { recordType: 'Task', recordId: task.id };
    const ask = await announceUpload(ctx, newId(), {
      fileName: 'logo.png',
      sizeBytes: logoBytes.length,
      sha256: sha(logoBytes),
      target,
      onDuplicate: 'ask',
    });
    const linked = await announceUpload(ctx, newId(), {
      fileName: 'logo.png',
      sizeBytes: logoBytes.length,
      sha256: sha(logoBytes),
      target,
      onDuplicate: 'link',
    });
    const linkedLogo = linked.status === 'linked' && linked.file.id === logo.id;
    const tried = await announceVersion(employeeUser, logo.id, await png(99), 'neu.png');
    const current = await currentUploader(logo.id);
    const branding = await ownerQuery<{ logo_file_id: string | null }>(pool, 'SELECT logo_file_id FROM unit_brandings WHERE unit_id = $1', [
      unitA,
    ]);
    const obs = `control(T new version before link)=${control.announce}/${control.upload} ask=${ask.status}${ask.status === 'duplicate' ? `(is logo: ${ask.duplicate.fileId === logo.id})` : ''} link=${linked.status}(is logo: ${linkedLogo}) T.newVersion announce=${tried.announce} upload=${tried.upload} logo.currentVersion=v${current?.version_no} uploadedByT=${current?.uploaded_by_id === employeeUser} branding.logo_file_id=${branding[0]?.logo_file_id === logo.id ? 'same file' : branding[0]?.logo_file_id}`;
    out(`A3logo ${obs}`);
    expect(control.announce, `control ${obs}`).not.toBe('ready');
    expect({ linkedLogo, uploadedByT: current?.uploaded_by_id === employeeUser }, `A3-logo ${obs}`).toEqual({
      linkedLogo: false,
      uploadedByT: false,
    });
  });
});

// ── A4 ───────────────────────────────────────────────────────────────────

describe("A4 a person's data export contains other people's personnel documents", () => {
  // KNOWN-ISSUE: review 05, F-03 (probe A4); the fix takes this mark off.
  it.fails('A4 the export of an HR person holds the document they filed for an employee', async () => {
    const hr = await createUser();
    await assignRole(hr, 'LA', unitA);
    clearGrantCache();
    await grant(hr, 'hr.personnel_file_internal_view', unitA);
    const employee = await createEmployee(await sa(), newId(), person());
    const secret = `GEHEIM-${tag}-${newId().slice(-6)}`;
    const docName = `Personalakte-${secret}.pdf`;
    const docBytes = Buffer.from(`%PDF-1.7\n% ${secret}\n%%EOF\n`);
    await documentFor(hr, employee.id, 'personalunterlage-sonstige', 'INTERNAL', docBytes, docName);
    const ownTag = `EIGEN-${tag}-${newId().slice(-6)}`;
    const task = await createTask(await as(hr), newId(), {
      unitId: unitA,
      title: `Probe A4 ${tag}`,
      description: null,
      assigneeUserId: employeeUser,
      dueOn: dayFromToday(3),
    });
    await put(hr, { recordType: 'Task', recordId: task.id }, Buffer.from(`%PDF-1.7\n% ${ownTag}\n%%EOF\n`), `${ownTag}.pdf`);
    await scanUploads();
    const jobId = newId();
    await requestPersonExport(await sa(), hr, jobId, { parts: ['files'], tableFormat: 'CSV', reason: 'Review 05 probe' });
    await runExports();
    const zip = unzipSync(new Uint8Array((await exportContent(await sa(), jobId)).bytes));
    const paths = Object.keys(zip);
    const texts = Object.entries(zip).map(([path, bytes]) => [path, strFromU8(bytes)] as const);
    const ownIn = texts.some(([path, text]) => path.includes(ownTag) || text.includes(ownTag));
    const leaks = texts.filter(([path, text]) => path.includes(secret) || text.includes(secret)).map(([path]) => path);
    const obs = `zipPaths=${JSON.stringify(paths)} ownTaskFileIn=${ownIn} pathsHoldingOtherPersonsDocument=${JSON.stringify(leaks)}`;
    out(`A4 ${obs}`);
    expect(ownIn, `control (own task file in the ZIP) ${obs}`).toBe(true);
    expect(leaks, `A4 ${obs}`).toEqual([]);
  });
});

// ── A5 ───────────────────────────────────────────────────────────────────

describe('A5 a director who is also an employee changes a warning in their own personnel file', () => {
  let director: string;
  let directorEmployee: string;
  let plainUser: string;
  let plainEmployee: string;
  let laHoldsDisciplinaryManage = '';
  beforeAll(async () => {
    director = await createUser();
    await assignRole(director, 'LA', unitA);
    directorEmployee = (await createEmployee(await sa(), newId(), person())).id;
    await link(director, directorEmployee);
    plainUser = await createUser();
    await assignRole(plainUser, 'EMP', unitA);
    plainEmployee = (await createEmployee(await sa(), newId(), person())).id;
    await link(plainUser, plainEmployee);
    const grants = (await as(director)).grants.units.get(unitA);
    laHoldsDisciplinaryManage = `LA holds disciplinary_manage=${Boolean(grants?.get('hr.disciplinary_manage'))} disciplinary_view=${Boolean(grants?.get('hr.disciplinary_view'))} personnel_file_manage=${Boolean(grants?.get('hr.personnel_file_manage'))}`;
    if (grants?.get('hr.disciplinary_manage')) throw new Error(`setup: ${laHoldsDisciplinaryManage} (needs a custom set-up)`);
  });
  const warningFor = async (employeeId: string) =>
    documentFor(superAdmin, employeeId, 'abmahnung', 'EMPLOYEE_VISIBLE', pdf(`Abmahnung ${tag}`), `Abmahnung-${newId().slice(-6)}.pdf`);
  /** Control: the plain employee reads their own marked warning and cannot remove it. */
  const plainControl = async () => {
    const warning = await warningFor(plainEmployee);
    const reads = (await myDocuments(await as(plainUser))).documents.some((doc) => doc.id === warning.id);
    const remove = await answer(removeFromRecord(await as(plainUser), warning.fileId, warning.linkId));
    return { warning, reads, remove, line: `control(plain employee reads=${reads} remove=${remove})` };
  };

  // KNOWN-ISSUE: review 05, F-04 (probe A5a); the fix takes this mark off.

  it.fails('A5a the director removes the warning (removeFromRecord)', async () => {
    const control = await plainControl();
    const warning = await warningFor(directorEmployee);
    const reads = (await myDocuments(await as(director))).documents.some((doc) => doc.id === warning.id);
    const result = await answer(removeFromRecord(await as(director), warning.fileId, warning.linkId));
    const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: warning.id }, select: { removedAt: true } }));
    const obs = `${laHoldsDisciplinaryManage} | ${control.line} | director reads own warning=${reads} removeFromRecord=${result} documentRemoved=${row.removedAt !== null}`;
    out(`A5a ${obs}`);
    expect(control.reads && control.remove !== 'ok', `control ${obs}`).toBe(true);
    expect(result, `A5a ${obs}`).not.toBe('ok');
    expect(row.removedAt, `A5a ${obs}`).toBeNull();
  });

  // KNOWN-ISSUE: review 05, F-04 (probe A5b); the fix takes this mark off.

  it.fails('A5b the director uploads a new version of the warning file', async () => {
    const control = await plainControl();
    const plainVersion = await announceVersion(plainUser, control.warning.fileId, pdf('plain'), 'plain.pdf');
    const warning = await warningFor(directorEmployee);
    const tried = await announceVersion(director, warning.fileId, pdf(`ersetzt ${tag}`), 'ersetzt.pdf');
    const current = await currentUploader(warning.fileId);
    const obs = `${laHoldsDisciplinaryManage} | ${control.line} control(plain employee new version=${plainVersion.announce}/${plainVersion.upload}) | director announce=${tried.announce} upload=${tried.upload} currentVersion=v${current?.version_no} uploadedByDirector=${current?.uploaded_by_id === director}`;
    out(`A5b ${obs}`);
    expect(control.reads && plainVersion.announce !== 'ready', `control ${obs}`).toBe(true);
    expect(tried.announce, `A5b ${obs}`).not.toBe('ready');
    expect(current?.uploaded_by_id, `A5b ${obs}`).not.toBe(director);
  });

  it('A5c the director changes the visibility of the warning', async () => {
    const control = await plainControl();
    const plainChange = await answer(
      updatePersonnelDocument(await as(plainUser), control.warning.id, { version: 1, visibility: 'INTERNAL' }),
    );
    const warning = await warningFor(directorEmployee);
    const version = (await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: warning.id }, select: { version: true } })))
      .version;
    const result = await answer(updatePersonnelDocument(await as(director), warning.id, { version, visibility: 'INTERNAL' }));
    const row = await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: warning.id }, select: { visibility: true } }));
    const obs = `${laHoldsDisciplinaryManage} | ${control.line} control(plain employee change=${plainChange}) | director change to INTERNAL=${result} visibilityNow=${row.visibility}`;
    out(`A5c ${obs}`);
    expect(control.reads && plainChange !== 'ok', `control ${obs}`).toBe(true);
    expect(result, `A5c ${obs}`).not.toBe('ok');
    expect(row.visibility, `A5c ${obs}`).toBe('EMPLOYEE_VISIBLE');
  });
});
