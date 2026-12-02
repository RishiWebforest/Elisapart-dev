// Review 06, probes of file A (docs/reviews/2026-12-02-review-06-review-05-fixes.md, appendix): each probe
// states the correct behaviour and is marked as an expected failure until its fix (review 06 decision 7).
// Review 06, temporary probes of file A (H1 to H5, S1, S2, A1 to A5, R1, T1, V1). Not product tests: each
// asserts the CORRECT behaviour, so it fails when the suspected defect exists. Each prints one observation
// line (PROBE_LOG=1) and checks a control first ("control ..."), so a failed set-up is not mistaken for the defect.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  addAssignment,
  announceUpload,
  askToConfirm,
  assignRole as giveRole,
  auditEntry,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  createPersonnelDocument,
  createTask,
  deactivateAccount,
  deactivateNow,
  disconnectDb,
  endDepartmentHead,
  fileDetail,
  finishOnboarding,
  fireDueReminders,
  getEmployee,
  grantRight,
  listDepartments,
  markOnboardingItem,
  newId,
  offboardingOf,
  onboardingOf,
  personnelDocument,
  personnelFile,
  reactivateEmployee,
  removeFromRecord,
  representationOf,
  reviewMasterValue,
  searchAudit,
  setDepartmentActive,
  setDepartmentHead,
  setDocumentTypeRules,
  setFixedSubstitute,
  setReplacementText,
  setUnitDepartment,
  startRepresentation,
  updateFile,
  uploadContent,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { authTx, endSession, startSession } from '../src/modules/auth/session.service';
import { berlinDate } from '../src/platform/dates';
import { FILE_REMINDERS } from '../src/platform/files/file-reminders';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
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
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const fresh = { stepUpAt: new Date() };
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());
const day = dayFromToday;
const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 probe r6' };

let unitA: string; // ZWA
let unitB: string; // ZWB
let unitC: string; // ZWC
let depA: string;
let depB: string;
let depC: string;
let functionId: string;
let superAdmin: string;
let directorA: string;
let directorC: string;
let dhRoleId: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZW6-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Sechs ${counter}`,
  email: `zw6-${newId()}@example.test`,
  phone: '+49 331 555 9600',
  entryDate: day(-100),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
let depCounter = 0;
async function department(unitId: string): Promise<{ departmentId: string; unitDepartmentId: string; version: number }> {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `W${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung W${depCounter} ${tag}`,
  });
  const row = await setUnitDepartment(await sa(), unitId, made.id, true);
  const unitDepartmentId = row.inUnit?.unitDepartmentId;
  if (!unitDepartmentId) throw new Error('setup: department not switched on');
  return { departmentId: made.id, unitDepartmentId, version: made.version };
}
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: 'Review 06 probe',
  });
  clearGrantCache();
}
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput>, roles: [string, string][]) {
  const made = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
async function headOf(unitId: string, departmentId: string) {
  return (await listDepartments(await sa(), unitId)).items.find((item) => item.id === departmentId)?.inUnit?.head ?? null;
}
async function rolesOf(userId: string, unitId?: string) {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId, ...(unitId ? { scopeUnitId: unitId } : {}) },
      select: { source: true, sourceId: true, endedAt: true, validTo: true, role: { select: { profile: true, key: true } } },
      orderBy: { createdAt: 'asc' },
    }),
  );
  return rows.map((r) => ({
    role: r.role.key,
    source: r.source,
    sourceId: r.sourceId,
    running: r.endedAt === null && (r.validTo === null || r.validTo > new Date()),
  }));
}
const roleLine = (rows: Awaited<ReturnType<typeof rolesOf>>) =>
  rows.map((r) => `${r.role}:${r.source}${r.running ? '' : '(ended)'}`).join(',') || 'none';
const holdsIn = async (userId: string, key: string, unitId: string) => Boolean((await as(userId)).grants.units.get(unitId)?.get(key));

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
async function documentFor(
  userId: string,
  employeeId: string,
  typeId: string,
  visibility: 'INTERNAL' | 'EMPLOYEE_VISIBLE',
  name: string,
  validUntil?: string,
) {
  const id = newId();
  await createPersonnelDocument(await as(userId), employeeId, id, { documentTypeId: typeId, visibility });
  const file = await put(userId, { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' }, pdf(name), name, {
    documentTypeId: typeId,
    ...(validUntil ? { validUntil } : {}),
  });
  return { id, fileId: file.id, linkId: file.linkId };
}
async function announceVersion(userId: string, fileId: string, bytes: Buffer, fileName: string, note?: string) {
  const ctx = await as(userId);
  const id = newId();
  try {
    const result = await announceUpload(ctx, id, {
      fileName,
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { fileId },
      onDuplicate: 'new',
      ...(note ? { note } : {}),
    });
    if (result.status !== 'ready') return { announce: result.status, upload: 'not sent' };
    return { announce: 'ready', upload: await answer(uploadContent(ctx, id, bytes)) };
  } catch (error) {
    return { announce: code(error), upload: 'not sent' };
  }
}
async function validityType() {
  const row = await system((tx) =>
    tx.documentType.findFirst({
      where: { personnel: true, validityDateMode: { not: 'NONE' }, sensitivity: 'NORMAL', value: { unitId: null } },
      select: { valueId: true, validityDateMode: true, value: { select: { code: true } } },
    }),
  );
  if (!row) throw new Error('setup: no personnel type with a validity date');
  return row;
}
async function accessRows(userId: string, documentId: string) {
  const rows = await ownerQuery<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1 AND entity_type = 'PersonnelDocument' AND entity_id = $2`,
    [userId, documentId],
  );
  return rows[0]?.n ?? 0;
}
const session = (userId: string, extra: { deviceKey?: string; previousSessionToken?: string } = {}) =>
  authTx((tx) => startSession(tx, { user: { id: userId, kind: 'INTERNAL' }, method: 'PASSWORD', client, ...extra }));
const ended = async (sessionId: string) => {
  const rows = await ownerQuery<{ ended_at: Date | null; end_reason: string | null }>(
    pool,
    `SELECT ended_at, end_reason FROM sessions WHERE id = $1`,
    [sessionId],
  );
  return rows[0]?.ended_at ? (rows[0].end_reason ?? 'ended') : 'open';
};

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZWA');
  unitB = await createUnit('ZWB');
  unitC = await createUnit('ZWC');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZWZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorC = await createUser();
  await assignRole(directorC, 'LA', unitC);
  clearGrantCache();
  depA = (await department(unitA)).unitDepartmentId;
  depB = (await department(unitB)).unitDepartmentId;
  depC = (await department(unitC)).unitDepartmentId;
  dhRoleId = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'DH' }, select: { id: true } }))).id;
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

// ── H1 ───────────────────────────────────────────────────────────────────

describe('H1 setting a department head and the rules for giving rights', () => {
  it('H1a an employee with the local master-data right makes itself head and gains the DH profile', async () => {
    const d = await department(unitA);
    const member = await createEmployee(await sa(), newId(), person({ unitDepartmentId: d.unitDepartmentId }));
    const u = await employeeWithAccount({}, [['EMP', unitA]]);
    await grant(u.userId, 'admin.master_data_local', unitA);
    const before = await answer(getEmployee(await as(u.userId), member.id));
    const selfGrant = await answer(
      giveRole(await as(u.userId), fresh, u.userId, newId(), { roleId: dhRoleId, scopeType: 'UNIT', scopeUnitId: unitA }),
    );
    const headId = newId();
    const result = await answer(
      setDepartmentHead(await as(u.userId), headId, { unitDepartmentId: d.unitDepartmentId, employeeId: u.id, effectiveFrom: today() }),
    );
    clearGrantCache();
    const roles = await rolesOf(u.userId, unitA);
    const fromHead = roles.filter((r) => r.source === 'DEPARTMENT_HEAD' && r.running);
    const after = await answer(getEmployee(await as(u.userId), member.id));
    const headed = (await as(u.userId)).headedDepartments.get(unitA) ?? [];
    const obs = `control before: U opens member=${before} assignRole(U gives U DH)=${selfGrant} | setDepartmentHead(U heads itself)=${result} rolesInA=${roleLine(roles)} headedInA=${headed.length} U opens member after=${after}`;
    out(`H1a ${obs}`);
    expect(before === 'NOT_FOUND' && selfGrant.startsWith('SELF_GRANT_NOT_ALLOWED'), `control ${obs}`).toBe(true);
    expect(result !== 'ok' || (fromHead.length === 0 && after === 'NOT_FOUND'), `H1a ${obs}`).toBe(true);
  });

  it('H1b a hotel director without the rights right gives an employee the DH profile through setting a head', async () => {
    const d = await department(unitA);
    const x = await employeeWithAccount({}, [['EMP', unitA]]);
    const laHolds = `LA holds master_data_local=${await holdsIn(directorA, 'admin.master_data_local', unitA)} rights_manage=${await holdsIn(directorA, 'admin.rights_manage', unitA)}`;
    const assign = await answer(
      giveRole(await as(directorA), fresh, x.userId, newId(), { roleId: dhRoleId, scopeType: 'UNIT', scopeUnitId: unitA }),
    );
    const jobsBefore = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' LIKE 'account.rights.%' AND data::text LIKE '%' || $1 || '%'`,
      [x.userId],
    );
    const result = await answer(
      setDepartmentHead(await as(directorA), newId(), { unitDepartmentId: d.unitDepartmentId, employeeId: x.id, effectiveFrom: today() }),
    );
    const jobsAfter = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' LIKE 'account.rights.%' AND data::text LIKE '%' || $1 || '%'`,
      [x.userId],
    );
    const roles = await rolesOf(x.userId, unitA);
    const fromHead = roles.filter((r) => r.source === 'DEPARTMENT_HEAD' && r.running);
    const obs = `${laHolds} | control assignRole(LA gives X DH)=${assign} | setDepartmentHead(LA, X)=${result} X rolesInA=${roleLine(roles)} rightsChangedJobsForX +${(jobsAfter[0]?.n ?? 0) - (jobsBefore[0]?.n ?? 0)}`;
    out(`H1b ${obs}`);
    expect(assign, `control ${obs}`).not.toBe('ok');
    expect(result !== 'ok' || fromHead.length === 0, `H1b ${obs}`).toBe(true);
  });
});

// ── H2 ───────────────────────────────────────────────────────────────────

describe('H2 a head planned for a later day that is withdrawn before its first day', () => {
  const controlWithdrawnToday = async () => {
    const d = await department(unitA);
    const p = await createEmployee(await sa(), newId(), person());
    const id = newId();
    await setDepartmentHead(await sa(), id, { unitDepartmentId: d.unitDepartmentId, employeeId: p.id, effectiveFrom: today() });
    const set = await headOf(unitA, d.departmentId);
    await endDepartmentHead(await sa(), id, { version: set?.version ?? 0, effectiveTo: today() });
    const after = await headOf(unitA, d.departmentId);
    return {
      ok: set !== null && after === null,
      line: `control head from today withdrawn today: before=${set ? 'shown' : 'none'} after=${after ? `${after.name} to ${after.effectiveTo}` : 'none'}`,
    };
  };

  it('H2a withdrawn by hand on its first day (today+7)', async () => {
    const control = await controlWithdrawnToday();
    const d = await department(unitA);
    const p = await createEmployee(await sa(), newId(), person());
    const id = newId();
    await setDepartmentHead(await sa(), id, { unitDepartmentId: d.unitDepartmentId, employeeId: p.id, effectiveFrom: day(7) });
    const set = await headOf(unitA, d.departmentId);
    const withdraw = await answer(endDepartmentHead(await sa(), id, { version: set?.version ?? 0, effectiveTo: day(7) }));
    const after = await headOf(unitA, d.departmentId);
    const obs = `${control.line} | head from +7: set=${set ? `${set.name} from ${set.effectiveFrom}` : 'none'} withdraw(to +7)=${withdraw} departmentsTab.head after=${after ? `${after.name} from ${after.effectiveFrom} to ${after.effectiveTo}` : 'none'}`;
    out(`H2a ${obs}`);
    expect(control.ok && set !== null && withdraw === 'ok', `control ${obs}`).toBe(true);
    expect(after, `H2a ${obs}`).toBeNull();
  });

  it('H2b withdrawn by deactivateNow before its first day', async () => {
    const control = await controlWithdrawnToday();
    const d = await department(unitA);
    const p = await createEmployee(await sa(), newId(), person());
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: d.unitDepartmentId, employeeId: p.id, effectiveFrom: day(7) });
    const set = await headOf(unitA, d.departmentId);
    const detail = await getEmployee(await sa(), p.id);
    const deactivated = await answer(deactivateNow(await sa(), p.id, { version: detail.version, reason: 'Review 06 probe' }));
    const after = await headOf(unitA, d.departmentId);
    const obs = `${control.line} | head from +7 set=${set ? 'shown' : 'none'} deactivateNow=${deactivated} departmentsTab.head after=${after ? `${after.name} from ${after.effectiveFrom} to ${after.effectiveTo}` : 'none'}`;
    out(`H2b ${obs}`);
    expect(control.ok && set !== null && deactivated === 'ok', `control ${obs}`).toBe(true);
    expect(after, `H2b ${obs}`).toBeNull();
  });

  it('H2c withdrawn by switching the department off in the hotel and on again', async () => {
    const control = await controlWithdrawnToday();
    const d = await department(unitA);
    const p = await createEmployee(await sa(), newId(), person());
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: d.unitDepartmentId, employeeId: p.id, effectiveFrom: day(7) });
    const set = await headOf(unitA, d.departmentId);
    const off = await answer(setUnitDepartment(await sa(), unitA, d.departmentId, false));
    const on = await answer(setUnitDepartment(await sa(), unitA, d.departmentId, true));
    const after = await headOf(unitA, d.departmentId);
    const obs = `${control.line} | head from +7 set=${set ? 'shown' : 'none'} off=${off} on=${on} departmentsTab.head after=${after ? `${after.name} from ${after.effectiveFrom} to ${after.effectiveTo}` : 'none'}`;
    out(`H2c ${obs}`);
    expect(control.ok && set !== null && off === 'ok' && on === 'ok', `control ${obs}`).toBe(true);
    expect(after, `H2c ${obs}`).toBeNull();
  });
});

// ── H3 ───────────────────────────────────────────────────────────────────

describe('H3 a department taken out of the central list and put back', () => {
  it('H3 the old head comes back after out of the list, back in, switched on again', async () => {
    // Control: switched off and on in the hotel itself.
    const c = await department(unitA);
    const hc = await employeeWithAccount({}, [['EMP', unitA]]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: c.unitDepartmentId, employeeId: hc.id, effectiveFrom: today() });
    await setUnitDepartment(await sa(), unitA, c.departmentId, false);
    await setUnitDepartment(await sa(), unitA, c.departmentId, true);
    const controlAfter = await headOf(unitA, c.departmentId);
    // Probe.
    const d = await department(unitA);
    const h = await employeeWithAccount({}, [['EMP', unitA]]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: d.unitDepartmentId, employeeId: h.id, effectiveFrom: today() });
    clearGrantCache();
    const headedBefore = ((await as(h.userId)).headedDepartments.get(unitA) ?? []).includes(d.unitDepartmentId);
    const outOf = await setDepartmentActive(await sa(), d.departmentId, { version: d.version, active: false }).then(
      (row) => ({ r: 'ok', version: row.version }),
      (error: unknown) => ({ r: code(error), version: d.version }),
    );
    const backIn = await setDepartmentActive(await sa(), d.departmentId, { version: outOf.version, active: true }).then(
      () => 'ok',
      (error: unknown) => code(error),
    );
    const on = await answer(setUnitDepartment(await sa(), unitA, d.departmentId, true));
    const after = await headOf(unitA, d.departmentId);
    clearGrantCache();
    const headedAfter = ((await as(h.userId)).headedDepartments.get(unitA) ?? []).includes(d.unitDepartmentId);
    const obs = `control off/on in the hotel: head after=${controlAfter ? controlAfter.name : 'none'} | probe headedBefore=${headedBefore} outOfList=${outOf.r} backIn=${backIn} switchedOnInA=${on} departmentsTab.head after=${after ? after.name : 'none'} headedDepartments has D=${headedAfter}`;
    out(`H3 ${obs}`);
    expect(controlAfter === null && headedBefore && outOf.r === 'ok' && backIn === 'ok' && on === 'ok', `control ${obs}`).toBe(true);
    expect({ head: after?.name ?? null, headed: headedAfter }, `H3 ${obs}`).toEqual({ head: null, headed: false });
  });
});

// ── H4 ───────────────────────────────────────────────────────────────────

describe('H4 a deactivated employee made department head', () => {
  it('H4a deactivated employee whose account stays active (a role in another hotel)', async () => {
    const d = await department(unitA);
    const e = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitC],
    ]);
    const detail = await getEmployee(await sa(), e.id);
    await deactivateNow(await sa(), e.id, { version: detail.version, reason: 'Review 06 probe' });
    const status = (await getEmployee(await sa(), e.id)).status;
    const account = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: e.userId }, select: { status: true } }))).status;
    const controlAdd = await answer(
      addAssignment(await sa(), e.id, newId(), {
        unitId: unitB,
        unitDepartmentId: depB,
        functionValueId: functionId,
        effectiveFrom: today(),
      }),
    );
    const result = await answer(
      setDepartmentHead(await sa(), newId(), { unitDepartmentId: d.unitDepartmentId, employeeId: e.id, effectiveFrom: today() }),
    );
    clearGrantCache();
    const roles = await rolesOf(e.userId, unitA);
    const headed = (await as(e.userId)).headedDepartments.get(unitA) ?? [];
    const head = await headOf(unitA, d.departmentId);
    const obs = `employee=${status} account=${account} control addAssignment=${controlAdd} | setDepartmentHead(deactivated E)=${result} rolesInA=${roleLine(roles)} headedInA=${headed.length} departmentsTab.head=${head ? head.name : 'none'}`;
    out(`H4a ${obs}`);
    expect(status === 'DEACTIVATED' && account === 'ACTIVE' && controlAdd.startsWith('INVALID_STATE'), `control ${obs}`).toBe(true);
    expect(result, `H4a ${obs}`).not.toBe('ok');
  });

  it('H4b deactivated employee whose account is deactivated too', async () => {
    const d = await department(unitA);
    const e = await employeeWithAccount({}, [['EMP', unitA]]);
    const detail = await getEmployee(await sa(), e.id);
    await deactivateNow(await sa(), e.id, { version: detail.version, reason: 'Review 06 probe' });
    const status = (await getEmployee(await sa(), e.id)).status;
    const account = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: e.userId }, select: { status: true } }))).status;
    const controlAdd = await answer(
      addAssignment(await sa(), e.id, newId(), {
        unitId: unitB,
        unitDepartmentId: depB,
        functionValueId: functionId,
        effectiveFrom: today(),
      }),
    );
    const result = await answer(
      setDepartmentHead(await sa(), newId(), { unitDepartmentId: d.unitDepartmentId, employeeId: e.id, effectiveFrom: today() }),
    );
    const roles = await rolesOf(e.userId, unitA);
    const head = await headOf(unitA, d.departmentId);
    const obs = `employee=${status} account=${account} control addAssignment=${controlAdd} | setDepartmentHead(deactivated E)=${result} rolesInA=${roleLine(roles)} departmentsTab.head=${head ? head.name : 'none'}`;
    out(`H4b ${obs}`);
    expect(status === 'DEACTIVATED' && account === 'DEACTIVATED' && controlAdd.startsWith('INVALID_STATE'), `control ${obs}`).toBe(true);
    expect(result, `H4b ${obs}`).not.toBe('ok');
  });
});

// ── H5 ───────────────────────────────────────────────────────────────────

describe('H5 withdrawing a head set by mistake', () => {
  it('H5 the two profiles the head gave stay after a withdrawal on the first day (observation)', async () => {
    const d = await department(unitA);
    const made = await createEmployee(await sa(), newId(), person({ unitId: unitB, unitDepartmentId: depB }));
    await addAssignment(await sa(), made.id, newId(), {
      unitId: unitA,
      unitDepartmentId: depA,
      functionValueId: functionId,
      effectiveFrom: day(-10),
    });
    const userId = await createUser();
    await assignRole(userId, 'EMP', unitB);
    await link(userId, made.id);
    const before = await rolesOf(userId, unitA);
    const headId = newId();
    await setDepartmentHead(await sa(), headId, { unitDepartmentId: d.unitDepartmentId, employeeId: made.id, effectiveFrom: today() });
    const given = (await rolesOf(userId, unitA)).filter((r) => r.source === 'DEPARTMENT_HEAD' && r.running);
    const set = await headOf(unitA, d.departmentId);
    const withdraw = await answer(endDepartmentHead(await sa(), headId, { version: set?.version ?? 0, effectiveTo: today() }));
    const left = (await rolesOf(userId, unitA)).filter((r) => r.source === 'DEPARTMENT_HEAD' && r.running);
    const obs = `rolesInA before=${roleLine(before)} | after setting head: fromHead=${given.map((r) => r.role).join(',')} | withdraw on first day=${withdraw} still running from the head=${left.map((r) => `${r.role}:${r.sourceId === headId ? 'this head' : r.sourceId}`).join(',') || 'none'}`;
    out(`H5 ${obs}`);
    expect(before.length === 0 && given.length === 2 && withdraw === 'ok', `control ${obs}`).toBe(true);
    expect(left.length, `H5 ${obs}`).toBe(0);
  });
});

// ── S1 ───────────────────────────────────────────────────────────────────

describe('S1 the shared-browser rule turned around', () => {
  it('S1a a colleague who copied the two cookies once signs the person out at will', async () => {
    const [c, m] = [await createUser(), await createUser()];
    const c1 = await session(c);
    const k = c1.deviceKey;
    // Control 1: the device cookie alone gets a new key and ends nothing.
    const alone = await session(m, { deviceKey: k });
    const afterAlone = await ended(c1.sessionId);
    // Control 2 (S-7, a real switch of person): C open, M signs in with K and C's open session cookie.
    const m1 = await session(m, { deviceKey: k, previousSessionToken: c1.sessionToken });
    const c1State = await ended(c1.sessionId);
    // C in their own browser (cookie K) signs in again.
    const c2 = await session(c, { deviceKey: k });
    const c2Before = await ended(c2.sessionId);
    // M, from anywhere, signs in with K and M's own session cookie.
    const m2 = await session(m, { deviceKey: k, previousSessionToken: m1.sessionToken });
    const c2After = await ended(c2.sessionId);
    const obs = `control K alone: newKey=${alone.deviceKey !== k} c1=${afterAlone} | control switch (K + c1 open): c1=${c1State} m1 keeps K=${m1.deviceKey === k} | c2 (C, K) keeps K=${c2.deviceKey === k} c2 before=${c2Before} | M again with K + m1: m2 keeps K=${m2.deviceKey === k} c2 after=${c2After}`;
    out(`S1a ${obs}`);
    expect(
      alone.deviceKey !== k && afterAlone === 'open' && c1State === 'REPLACED_BY_SIGN_IN' && c2Before === 'open',
      `control ${obs}`,
    ).toBe(true);
    expect(c2After, `S1a ${obs}`).toBe('open');
  });

  it('S1b an ended session token of another account still makes the sign-in keep the device key', async () => {
    const [c, m] = [await createUser(), await createUser()];
    const c1 = await session(c);
    const k = c1.deviceKey;
    const alone = await session(m, { deviceKey: k });
    await authTx((tx) => endSession(tx, c1.sessionId, 'LOGOUT'));
    const c1State = await ended(c1.sessionId);
    const m1 = await session(m, { deviceKey: k, previousSessionToken: c1.sessionToken });
    const obs = `control K alone: newKey=${alone.deviceKey !== k} | c1=${c1State} | M with K + ended c1 token: keeps K=${m1.deviceKey === k}`;
    out(`S1b ${obs}`);
    expect(alone.deviceKey !== k && c1State === 'LOGOUT', `control ${obs}`).toBe(true);
    expect(m1.deviceKey === k, `S1b ${obs}`).toBe(false);
  });
});

// ── S2 ───────────────────────────────────────────────────────────────────

describe('S2 two sign-ins of one person at the same moment', () => {
  const rounds = async (endFirst: boolean) => {
    const outcomes: string[] = [];
    let raw = 0;
    let sameKey = 0;
    for (let round = 0; round < 12; round += 1) {
      const [p, other] = [await createUser(), await createUser()];
      const o = await session(other);
      if (endFirst) await authTx((tx) => endSession(tx, o.sessionId, 'LOGOUT'));
      let results: Array<{ r: string; key: string | null }>;
      try {
        results = await atTheSameMoment(
          (tx) => tx.$executeRawUnsafe('LOCK TABLE devices IN SHARE MODE'),
          [0, 1].map(
            () => () =>
              session(p, { deviceKey: o.deviceKey, previousSessionToken: o.sessionToken }).then(
                (s) => ({ r: 'ok', key: s.deviceKey }),
                (error: unknown) => ({ r: code(error), key: null }),
              ),
          ),
        );
      } catch (error) {
        results = [{ r: `helper: ${String(error).slice(0, 80)}`, key: null }];
      }
      const line = results.map((x) => x.r).join('+');
      outcomes.push(line);
      if (results.some((x) => x.r.startsWith('non-app-error'))) raw += 1;
      if (results.length === 2 && results.every((x) => x.r === 'ok' && x.key === o.deviceKey)) sameKey += 1;
    }
    return { outcomes, raw, sameKey };
  };

  it('S2a the token of an OPEN session of another person on K', async () => {
    const result = await rounds(false);
    const obs = `12 rounds: rawErrors=${result.raw} bothOkSameKey=${result.sameKey} outcomes=${JSON.stringify([...new Set(result.outcomes)])}`;
    out(`S2a ${obs}`);
    expect(
      result.outcomes.every((line) => !line.startsWith('helper')),
      `control (calls met at the lock) ${obs}`,
    ).toBe(true);
    expect(result.raw, `S2a ${obs}`).toBe(0);
  });

  it('S2b the token of an ENDED session of another person on K', async () => {
    const result = await rounds(true);
    const obs = `12 rounds: rawErrors=${result.raw} bothOkSameKey=${result.sameKey} outcomes=${JSON.stringify([...new Set(result.outcomes)])}`;
    out(`S2b ${obs}`);
    expect(
      result.outcomes.every((line) => !line.startsWith('helper')),
      `control (calls met at the lock) ${obs}`,
    ).toBe(true);
    expect(result.raw, `S2b ${obs}`).toBe(0);
  });
});

// ── A1 ───────────────────────────────────────────────────────────────────

describe("A1 the audit search and an internal warning's FILE", () => {
  // KNOWN-ISSUE: review 06, F-05 (probe A1); the fix takes this mark off.
  it.fails('A1 a director without the right sees the entries of the file of an internal warning', async () => {
    const uniq = `zw${tag}a1`;
    const employee = await createEmployee(await sa(), newId(), person({ unitId: unitC, unitDepartmentId: depC }));
    const doc = await documentFor(superAdmin, employee.id, types.abmahnung as string, 'INTERNAL', `Abmahnung-${uniq}.pdf`);
    await scanUploads();
    const version = await announceVersion(superAdmin, doc.fileId, pdf(`v2 ${uniq}`), `Abmahnung-v2-${uniq}.pdf`, `Notiz ${uniq}`);
    const fileRow = await system((tx) => tx.file.findUniqueOrThrow({ where: { id: doc.fileId }, select: { version: true, title: true } }));
    const retitle = await answer(updateFile(await sa(), doc.fileId, { version: fileRow.version, title: `Neuer Titel ${uniq}` }));
    if (version.upload !== 'ok' || retitle !== 'ok')
      throw new Error(`setup: new version ${version.announce}/${version.upload} retitle ${retitle}`);

    const controlOpen = await answer(personnelDocument(await as(directorC), doc.id));
    const entries: Awaited<ReturnType<typeof searchAudit>>['entries'] = [];
    let cursor: string | null = null;
    let search = 'ok';
    try {
      for (let page = 0; page < 20; page += 1) {
        const result = await searchAudit(await as(directorC), { unit: unitC }, cursor);
        entries.push(...result.entries);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
    } catch (error) {
      search = code(error);
    }
    const aboutDoc = entries.filter((e) => e.entityId === doc.id || e.rootId === doc.id);
    const aboutFile = entries.filter((e) => e.entityId === doc.fileId || e.rootId === doc.fileId || JSON.stringify(e).includes(uniq));
    const shown = aboutFile.map(
      (e) =>
        `${e.entity}/${e.action} label=${JSON.stringify(e.record.label)} reason=${JSON.stringify(e.reason)} changes=${JSON.stringify(e.changes.map((c) => `${c.field}:${JSON.stringify(c.old)}->${JSON.stringify(c.new)}`))}`,
    );
    const opened = aboutFile[0] ? await answer(auditEntry(await as(directorC), aboutFile[0].id)) : 'no entry to open';
    const obs = `control director opens document=${controlOpen} search=${search} entries about the PersonnelDocument=${aboutDoc.length} | entries about the File=${aboutFile.length} ${JSON.stringify(shown)} auditEntry(first)=${opened}`;
    out(`A1 ${obs}`);
    expect(controlOpen === 'NOT_FOUND' && search === 'ok' && aboutDoc.length === 0, `control ${obs}`).toBe(true);
    expect({ fileEntries: aboutFile.length, opened: aboutFile.length ? opened : 'NOT_FOUND' }, `A1 ${obs}`).toEqual({
      fileEntries: 0,
      opened: 'NOT_FOUND',
    });
  });
});

// ── A2 ───────────────────────────────────────────────────────────────────

describe('A2 notifications write "opened" lines to the access log of an internal document', () => {
  let docId: string;
  let fileId: string;
  let manager: string;
  let colleague: string;
  let controlDelta = 0;
  beforeAll(async () => {
    const validity = await validityType();
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentFor(superAdmin, employee.id, validity.valueId, 'INTERNAL', `Intern-${tag}-a2.pdf`, day(5));
    docId = doc.id;
    fileId = doc.fileId;
    manager = await createUser();
    await assignRole(manager, 'LA', unitA);
    colleague = await createUser();
    await assignRole(colleague, 'LA', unitA);
    clearGrantCache();
    await grant(manager, 'hr.personnel_file_internal_view', unitA);
    await grant(colleague, 'hr.personnel_file_internal_view', unitA);
    await scanUploads();
    // Control: a real opening writes one row.
    const before = await accessRows(manager, docId);
    await fileDetail(await as(manager), fileId);
    controlDelta = (await accessRows(manager, docId)) - before;
  });

  // KNOWN-ISSUE: review 06, F-06 (probe A2a); the fix takes this mark off.
  it.fails('A2a the validity reminder delivered to who manages the file logs an opening', async () => {
    const holds = `manager holds personnel_file_manage=${await holdsIn(manager, 'hr.personnel_file_manage', unitA)}`;
    const reminders = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM reminders WHERE entity_type = 'File' AND entity_id = $1 AND state = 'SCHEDULED'`,
      [fileId],
    );
    const before = await accessRows(manager, docId);
    const fired = await fireDueReminders({ now: new Date(Date.now() + 9 * 86_400_000), only: { entityType: 'File', entityId: fileId } });
    const delivered = await deliverNotifications();
    const told = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1 AND entity_id = $2`,
      [manager, fileId],
    );
    const delta = (await accessRows(manager, docId)) - before;
    const obs = `${holds} control real opening +${controlDelta} | scheduledReminders=${reminders[0]?.n} fired=${JSON.stringify(fired)} fanouts=${delivered} managerNotified=${told[0]?.n} accessLog rows for the manager +${delta}`;
    out(`A2a ${obs}`);
    expect(controlDelta === 1 && fired.sent > 0, `control ${obs}`).toBe(true);
    expect(delta, `A2a ${obs}`).toBe(0);
  });

  // KNOWN-ISSUE: review 06, F-06 (probe A2b); the fix takes this mark off.
  it.fails('A2b asking a colleague to confirm logs an opening in the colleague name', async () => {
    const before = await accessRows(colleague, docId);
    const saBefore = await accessRows(superAdmin, docId);
    const asked = await answer(askToConfirm(await sa(), fileId, { userIds: [colleague] }));
    const delta = (await accessRows(colleague, docId)) - before;
    const saDelta = (await accessRows(superAdmin, docId)) - saBefore;
    const obs = `control real opening +${controlDelta} | askToConfirm(SA asks colleague)=${asked} accessLog rows colleague +${delta} SA (the asker) +${saDelta}`;
    out(`A2b ${obs}`);
    expect(controlDelta === 1 && asked === 'ok', `control ${obs}`).toBe(true);
    expect(delta, `A2b ${obs}`).toBe(0);
  });
});

// ── A3 ───────────────────────────────────────────────────────────────────

describe("A3 a merge of a hotel's document type changes which documents are warnings", () => {
  // KNOWN-ISSUE: review 06, F-07 (probe A3); the fix takes this mark off.
  it.fails('A3 a disciplinary hotel type merged into a normal central type opens the warning to a reader', async () => {
    const target = types['personalunterlage-sonstige'] as string;
    const targetSensitivity = (
      await system((tx) => tx.documentType.findUnique({ where: { valueId: target }, select: { sensitivity: true } }))
    )?.sensitivity;
    const localId = newId();
    const created = await answer(
      createMasterValue(await as(directorA), localId, {
        listKey: 'document-type',
        label: `ZW Hausabmahnung ${tag}`,
        unitId: unitA,
        centralMappingId: target,
      }),
    );
    if (created !== 'ok') throw new Error(`setup: hotel type ${created}`);
    const rulesVersion =
      (await system((tx) => tx.documentType.findUnique({ where: { valueId: localId }, select: { version: true } })))?.version ?? 0;
    const marked = await answer(
      setDocumentTypeRules(await sa(), localId, { validity: 'NONE', personnel: true, sensitivity: 'DISCIPLINARY', version: rulesVersion }),
    );
    if (marked !== 'ok') throw new Error(`setup: marks ${marked}`);
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentFor(superAdmin, employee.id, localId, 'EMPLOYEE_VISIBLE', `Hausabmahnung-${tag}.pdf`);
    const reader = await createUser();
    await assignRole(reader, 'LA', unitA);
    clearGrantCache();
    const holds = `reader holds personnel_file_view=${await holdsIn(reader, 'hr.personnel_file_view', unitA)} disciplinary_view=${await holdsIn(reader, 'hr.disciplinary_view', unitA)}; target sensitivity=${targetSensitivity}`;
    const before = await answer(personnelDocument(await as(reader), doc.id));
    const value = await system((tx) =>
      tx.masterValue.findUniqueOrThrow({ where: { id: localId }, select: { version: true, reviewStatus: true } }),
    );
    const merge = await answer(
      reviewMasterValue(await sa(), localId, { version: value.version, outcome: 'MERGE', mergeIntoId: target, note: 'Review 06 probe' }),
    );
    clearGrantCache();
    const after = await answer(personnelDocument(await as(reader), doc.id));
    const listed = (await personnelFile(await as(reader), employee.id)).documents.some((d) => d.id === doc.id);
    const nowType = (
      await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id: doc.id }, select: { documentTypeId: true } }))
    ).documentTypeId;
    const obs = `${holds} | control reader opens before merge=${before} (review ${value.reviewStatus}) | merge=${merge} document type now=${nowType === target ? 'central normal type' : nowType === localId ? 'hotel type' : nowType} reader opens after=${after} listedInFile=${listed}`;
    out(`A3 ${obs}`);
    expect(before, `control ${obs}`).toBe('NOT_FOUND');
    expect(merge !== 'ok' || (after === 'NOT_FOUND' && !listed), `A3 ${obs}`).toBe(true);
  });
});

// ── A4 ───────────────────────────────────────────────────────────────────

describe('A4 validity reminders when the planned recipient no longer matches', () => {
  // KNOWN-ISSUE: review 06, F-08 (probe A4); the fix takes this mark off.
  it.fails('A4 the person account is deactivated: the reminder reaches nobody', async () => {
    const validity = await validityType();
    const employee = await createEmployee(await sa(), newId(), person());
    const account = await createUser();
    await assignRole(account, 'EMP', unitA);
    await link(account, employee.id);
    const doc = await documentFor(superAdmin, employee.id, validity.valueId, 'EMPLOYEE_VISIBLE', `Gueltig-${tag}-a4.pdf`, day(30));
    const [row] = await ownerQuery<{ id: string; unit_id: string; purpose: string; anchor_at: Date; recipient_user_id: string }>(
      pool,
      `SELECT id, unit_id, purpose, anchor_at, recipient_user_id FROM reminders WHERE entity_type = 'File' AND entity_id = $1 AND state = 'SCHEDULED' ORDER BY fire_at LIMIT 1`,
      [doc.fileId],
    );
    if (!row) throw new Error('setup: no reminder planned');
    const check = () =>
      system((tx) =>
        FILE_REMINDERS.check(
          tx,
          {
            id: row.id,
            unitId: row.unit_id,
            entityType: 'File',
            entityId: doc.fileId,
            purpose: row.purpose,
            anchorAt: new Date(row.anchor_at),
            recipientUserId: row.recipient_user_id,
          },
          new Date(),
        ),
      );
    const control = JSON.stringify(await check());
    const deactivated = await answer(deactivateAccount(await sa(), account, { reason: 'Review 06 probe' }));
    const after = JSON.stringify(await check());
    const obs = `reminder recipient is the person=${row.recipient_user_id === account} | control (active) check=${control} | deactivateAccount=${deactivated} | check after=${after}`;
    out(`A4 ${obs}`);
    expect(
      row.recipient_user_id === account && control.includes('hr.personnel_file_manage') && deactivated === 'ok',
      `control ${obs}`,
    ).toBe(true);
    expect(after.includes('hr.personnel_file_manage'), `A4 ${obs}`).toBe(true);
  });
});

// ── A5 ───────────────────────────────────────────────────────────────────

describe('A5 the audit search counts entries it hides', () => {
  // KNOWN-ISSUE: review 06, F-05 (probe A5); the fix takes this mark off.
  it.fails('A5 a director searching for the reason of a removed internal warning gets a total without entries', async () => {
    const uniq = `zw${tag}a5q`;
    const employee = await createEmployee(await sa(), newId(), person({ unitId: unitC, unitDepartmentId: depC }));
    const doc = await documentFor(superAdmin, employee.id, types.abmahnung as string, 'INTERNAL', `Abmahnung-${tag}-a5.pdf`);
    await removeFromRecord(await sa(), doc.fileId, doc.linkId, `Abmahnung Probe ${uniq}`);
    const saPage = await searchAudit(await sa(), { unit: unitC, q: uniq });
    const laPage = await searchAudit(await as(directorC), { unit: unitC, q: uniq });
    const obs = `control SA: total=${saPage.total} shown=${saPage.entries.length} | director C: total=${laPage.total} shown=${laPage.entries.length}`;
    out(`A5 ${obs}`);
    expect(saPage.entries.length >= 1 && saPage.total === saPage.entries.length, `control ${obs}`).toBe(true);
    expect(laPage.total, `A5 ${obs}`).toBe(laPage.entries.length);
  });
});

// ── R1 ───────────────────────────────────────────────────────────────────

describe('R1 the replacement text overwritten without a version', () => {
  // KNOWN-ISSUE: review 06, F-16 (probe R1); the fix takes this mark off.
  it.fails('R1 a change of the Central text without a version is accepted', async () => {
    const key = 'hr.employee.salary';
    const original = await system((tx) =>
      tx.fieldMaskRule.findFirst({
        where: { fieldKey: key, unitId: null },
        select: { replacementText: true, version: true, active: true },
      }),
    );
    if (!original) throw new Error('setup: no Central text');
    const texts = original.replacementText as { de?: string; en?: string };
    try {
      const stale = await answer(setReplacementText(await sa(), key, { unitId: null, de: `Alt ${tag}`, version: original.version + 5 }));
      const first = await answer(setReplacementText(await sa(), key, { unitId: null, de: `Probe A ${tag}`, version: original.version }));
      const noVersion = await answer(setReplacementText(await sa(), key, { unitId: null, de: `Probe B ${tag}` }));
      const now = await system((tx) =>
        tx.fieldMaskRule.findFirst({ where: { fieldKey: key, unitId: null }, select: { replacementText: true } }),
      );
      const obs = `control stale version=${stale} change with version=${first} | change WITHOUT version=${noVersion} text now=${JSON.stringify(now?.replacementText)}`;
      out(`R1 ${obs}`);
      expect(stale === 'VERSION_CONFLICT' && first === 'ok', `control ${obs}`).toBe(true);
      expect(noVersion, `R1 ${obs}`).not.toBe('ok');
    } finally {
      const current = await system((tx) =>
        tx.fieldMaskRule.findFirst({ where: { fieldKey: key, unitId: null }, select: { version: true } }),
      );
      await setReplacementText(await sa(), key, { unitId: null, de: texts.de ?? '', en: texts.en ?? null, version: current?.version });
      const back = await system((tx) =>
        tx.fieldMaskRule.findFirst({ where: { fieldKey: key, unitId: null }, select: { replacementText: true } }),
      );
      if (JSON.stringify(back?.replacementText) !== JSON.stringify({ de: texts.de, ...(texts.en ? { en: texts.en } : {}) }))
        out(`R1 WARNING: Central text not put back exactly: ${JSON.stringify(back?.replacementText)} vs ${JSON.stringify(texts)}`);
    }
  });
});

// ── T1 ───────────────────────────────────────────────────────────────────

describe("T1 the three tabs for a reader of the person's second hotel", () => {
  it('T1 a director of the second hotel gets managedElsewhere and every change is refused', async () => {
    const reader = await createUser();
    await assignRole(reader, 'LA', unitB);
    const homeDirector = await createUser();
    await assignRole(homeDirector, 'LA', unitA);
    clearGrantCache();
    await grant(reader, 'admin.users_manage', unitB);
    await grant(homeDirector, 'admin.users_manage', unitA);
    const p = await employeeWithAccount({}, [['EMP', unitA]]);
    await addAssignment(await sa(), p.id, newId(), {
      unitId: unitB,
      unitDepartmentId: depB,
      functionValueId: functionId,
      effectiveFrom: today(),
    });
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unitA);
    await assignRole(substitute, 'EMP', unitB);
    clearGrantCache();

    // Control: the director of the home hotel.
    const hOn = await onboardingOf(await as(homeDirector), p.id);
    const hOff = await offboardingOf(await as(homeDirector), p.id);
    const hRep = await representationOf(await as(homeDirector), p.id);
    const hMark = await answer(
      markOnboardingItem(await as(homeDirector), p.id, 'invitation', { version: hOn.version, reason: 'Review 06 probe' }),
    );
    const controlLine = `home director: on.managedElsewhere=${hOn.managedElsewhere} may=${JSON.stringify(hOn.may)} off.managedElsewhere=${hOff.managedElsewhere} may=${JSON.stringify(hOff.may)} rep.managedElsewhere=${hRep.managedElsewhere} may=${JSON.stringify(hRep.may)} markOnboardingItem=${hMark}`;

    // Probe: the director of the second hotel.
    const rOn = await onboardingOf(await as(reader), p.id);
    const rOff = await offboardingOf(await as(reader), p.id);
    const rRep = await answer(representationOf(await as(reader), p.id));
    const rRepView = rRep === 'ok' ? await representationOf(await as(reader), p.id) : null;
    const version = (await getEmployee(await sa(), p.id)).version;
    const calls = {
      markOnboardingItem: await answer(markOnboardingItem(await as(reader), p.id, 'role', { version, reason: 'Review 06 probe' })),
      finishOnboarding: await answer(finishOnboarding(await as(reader), p.id, { version })),
      deactivateNow: await answer(deactivateNow(await as(reader), p.id, { version, reason: 'Review 06 probe' })),
      reactivateEmployee: await answer(reactivateEmployee(await as(reader), p.id, { version, reason: 'Review 06 probe' })),
      setFixedSubstitute: await answer(
        setFixedSubstitute(await as(reader), newId(), {
          employeeId: p.id,
          substituteUserId: substitute,
          validFrom: today(),
          coversTasksAndApprovals: false,
        }),
      ),
      startRepresentation: await answer(
        startRepresentation(await as(reader), newId(), {
          employeeId: p.id,
          substituteUserId: substitute,
          startsAt: new Date().toISOString(),
          endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        }),
      ),
    };
    const stillActive = (await getEmployee(await sa(), p.id)).status;
    const probeLine = `second-hotel director: on.managedElsewhere=${rOn.managedElsewhere} may=${JSON.stringify(rOn.may)} off.managedElsewhere=${rOff.managedElsewhere} may=${JSON.stringify(rOff.may)} representationOf=${rRep}${rRepView ? ` managedElsewhere=${rRepView.managedElsewhere} may=${JSON.stringify(rRepView.may)}` : ''} calls=${JSON.stringify(calls)} status after=${stillActive}`;
    const obs = `${controlLine} | ${probeLine}`;
    out(`T1 ${obs}`);
    expect(
      !hOn.managedElsewhere &&
        !hOff.managedElsewhere &&
        !hRep.managedElsewhere &&
        hOn.may.markNotApplicable &&
        hRep.may.manage &&
        hMark === 'ok',
      `control ${obs}`,
    ).toBe(true);
    const flags = [...Object.values(rOn.may), ...Object.values(rOff.may), ...(rRepView ? Object.values(rRepView.may) : [])];
    expect(
      {
        on: rOn.managedElsewhere,
        off: rOff.managedElsewhere,
        rep: rRepView ? rRepView.managedElsewhere : rRep,
        anyMay: flags.some(Boolean),
        accepted: Object.entries(calls)
          .filter(([, r]) => r === 'ok' || r.startsWith('non-app-error'))
          .map(([k]) => k),
      },
      `T1 ${obs}`,
    ).toEqual({ on: true, off: true, rep: true, anyMay: false, accepted: [] });
  });
});

// ── V1 ───────────────────────────────────────────────────────────────────

describe('V1 the file viewer offers "new version" where the server refuses it', () => {
  // KNOWN-ISSUE: review 06, F-16 (probe V1); the fix takes this mark off.
  it.fails('V1 a file on two tasks, the reader sees only one', async () => {
    const t = await createUser();
    await assignRole(t, 'EMP', unitA);
    const other = await createUser();
    await assignRole(other, 'EMP', unitA);
    clearGrantCache();
    const task = async (assignee: string, name: string) =>
      createTask(await as(directorA), newId(), {
        unitId: unitA,
        title: `Probe V1 ${name} ${tag}`,
        description: null,
        assigneeUserId: assignee,
        dueOn: day(3),
      });
    const taskA = await task(other, 'A');
    const taskB = await task(t, 'B');
    // Control: a file on task B only.
    const onlyB = await put(superAdmin, { recordType: 'Task', recordId: taskB.id }, pdf('nur B'), `nurB-${tag}.pdf`);
    // Probe: a file on task A, linked onto task B with "use the existing file".
    const content = pdf(`beide ${tag}`);
    const shared = await put(superAdmin, { recordType: 'Task', recordId: taskA.id }, content, `beide-${tag}.pdf`);
    const linked = await announceUpload(await sa(), newId(), {
      fileName: `beide-${tag}.pdf`,
      sizeBytes: content.length,
      sha256: sha(content),
      target: { recordType: 'Task', recordId: taskB.id },
      onDuplicate: 'link',
    });
    if (linked.status !== 'linked' || linked.file.id !== shared.id) throw new Error(`setup: link answered ${linked.status}`);
    await scanUploads();
    const controlFlag = (await fileDetail(await as(t), onlyB.id)).may.newVersion;
    const controlTry = await announceVersion(t, onlyB.id, pdf('nur B v2'), `nurB-v2-${tag}.pdf`);
    const detail = await fileDetail(await as(t), shared.id);
    const tried = await announceVersion(t, shared.id, pdf('beide v2'), `beide-v2-${tag}.pdf`);
    const obs = `control file on B only: may.newVersion=${controlFlag} announce=${controlTry.announce}/${controlTry.upload} | file on A and B, reader sees records=${JSON.stringify(detail.records.map((r) => r.label))} may.newVersion=${detail.may.newVersion} announce=${tried.announce}/${tried.upload}`;
    out(`V1 ${obs}`);
    expect(controlFlag === true && controlTry.announce === 'ready' && controlTry.upload === 'ok', `control ${obs}`).toBe(true);
    expect(detail.may.newVersion, `V1 ${obs}`).toBe(tried.announce === 'ready');
  });
});
