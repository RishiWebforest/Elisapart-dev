// Review 09, probes of file C (docs/reviews/2026-12-16-review-09-review-08-fixes.md, appendix; the review's
// `zzr9-c.test.ts`): people, rights and representations. P9-AD (a director changed between acting and permanent),
// P9-LD and P9-HD (deactivation against the rights page's lock order, with the deterministic hold), P9-SG (the
// reminder before a timed sensitive right ends), P9-OD (a deactivated person removes their own document), P9-SP (the
// substitute picker).
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 09 decision 11);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
// Hotels ZZG and ZZH (P9-AD), ZZI (the rest); ZZJ is the central unit when the database has none. P9-SP runs last: it
// adds 31 Super Admins and switches their accounts off once it has asked the picker.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  buildAuthContext,
  changeHotelDirector,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createOwnDocument,
  createPersonnelDocument,
  createTask,
  deactivateNow,
  disconnectDb,
  grantRight,
  newId,
  removeFromRecord,
  setDepartmentHead,
  setFixedSubstitute,
  setUnitDepartment,
  startRepresentation,
  substituteCandidates,
  takeOverTask,
  uploadContent,
  type CreateEmployeeInput,
} from '../src';
import { runSensitiveGrantReminders } from '../src/modules/access/granting.service';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { scanUploads } from '../src/testing';
import { holdLine, holdThen, isDatabaseError } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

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
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const fresh = () => ({ stepUpAt: new Date() });
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());
const todayDate = () => new Date(`${today()}T00:00:00Z`);
const day = dayFromToday;
const REASON = 'Review 09 probe';
const LOCK_USER = 'SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE';

let unitA: string; // ZZI
let unitC: string; // ZZG (P9-AD probe)
let unitD: string; // ZZH (P9-AD control)
let depA: string;
let depC: string;
let depD: string;
let functionId: string;
let superAdmin: string;
const types: Record<string, string> = {};
let counter = 0;
let depCounter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZR9C-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Neun C ${counter}`,
  email: `zr9c-${newId()}@example.test`,
  phone: '+49 331 555 9903',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
async function department(unitId: string): Promise<string> {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `Z9C${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung Z9C ${depCounter} ${tag}`,
  });
  const row = await setUnitDepartment(await sa(), unitId, made.id, true);
  if (!row.inUnit?.unitDepartmentId) throw new Error('setup: department not switched on');
  return row.inUnit.unitDepartmentId;
}
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
async function employeeWithAccount(roles: [string, string | undefined][], overrides: Partial<CreateEmployeeInput> = {}) {
  const made = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
const accountStatus = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { status: true } }))).status;
const lifecycleOf = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { lifecycleStatus: true } }))).lifecycleStatus;
/** The roles of an account in a unit, as `KEY(acting)` with `(ended)` for one that does not run now. */
async function rolesIn(userId: string, unitId: string) {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId, scopeUnitId: unitId },
      orderBy: { createdAt: 'asc' },
      select: { acting: true, validFrom: true, validTo: true, endedAt: true, role: { select: { key: true } } },
    }),
  );
  const now = new Date();
  return (
    rows
      .map((r) => {
        const running = r.validFrom <= now && (r.endedAt === null || r.endedAt > now) && (r.validTo === null || r.validTo > now);
        return `${r.role.key}${r.acting ? '(acting)' : ''}${running ? '' : '(ended)'}`;
      })
      .join(',') || 'none'
  );
}
const representation = (principal: string, substitute: string, status: 'ACTIVE' | 'SCHEDULED') => {
  const now = Date.now();
  return {
    id: newId(),
    unitId: unitA,
    principalUserId: principal,
    substituteUserId: substitute,
    startsAt: new Date(status === 'ACTIVE' ? now - 60_000 : now + 30 * 86_400_000),
    endsAt: new Date(status === 'ACTIVE' ? now + 86_400_000 : now + 35 * 86_400_000),
    status,
    ...(status === 'ACTIVE' ? { activatedAt: new Date(now) } : {}),
  };
};

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZZI');
  unitC = await createUnit('ZZG');
  unitD = await createUnit('ZZH');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZZJ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  depA = await department(unitA);
  depC = await department(unitC);
  depD = await department(unitD);
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
  if (!types['personalunterlage-sonstige']) throw new Error('setup: personnel types missing');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P9-AD ────────────────────────────────────────────────────────────────

describe("P9-AD changing a hotel director between acting and permanent ends that director's own representations", () => {
  /** In a fresh hotel: E linked to D, D made acting director (D's only role there unless `alsoEmp`); S stands in for E. */
  const setUp = async (unitId: string, dep: string, alsoEmp: boolean) => {
    const employee = await createEmployee(await sa(), newId(), person({ unitId, unitDepartmentId: dep }));
    const director = await createUser();
    if (alsoEmp) await assignRole(director, 'EMP', unitId);
    await link(director, employee.id);
    const named = await answer(
      changeHotelDirector(await sa(), fresh(), unitId, { userId: director, acting: true, effectiveFrom: today() }),
    );
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unitId);
    clearGrantCache();
    const fixedId = newId();
    const fixed = await answer(
      setFixedSubstitute(await sa(), fixedId, {
        employeeId: employee.id,
        substituteUserId: substitute,
        validFrom: today(),
        coversTasksAndApprovals: true,
      }),
    );
    const representationId = newId();
    const started = await answer(
      startRepresentation(await sa(), representationId, {
        employeeId: employee.id,
        substituteUserId: substitute,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    );
    clearGrantCache();
    const task = await createTask(await sa(), newId(), {
      unitId,
      title: `P9-AD ${tag} ${counter}`,
      description: null,
      assigneeUserId: director,
      dueOn: day(3),
    });
    const took = await answer(takeOverTask(await as(substitute), representationId, task.id));
    const before = await rolesIn(director, unitId);
    return { unitId, director, fixedId, representationId, named, fixed, started, took, before, taskId: task.id };
  };
  const after = async (s: Awaited<ReturnType<typeof setUp>>) => {
    const rep = await system((tx) =>
      tx.representation.findUniqueOrThrow({ where: { id: s.representationId }, select: { status: true, endReason: true } }),
    );
    const summaries = await system((tx) => tx.returnSummary.count({ where: { representationIds: { has: s.representationId } } }));
    const fixed = await system((tx) =>
      tx.fixedSubstitute.findUniqueOrThrow({ where: { id: s.fixedId }, select: { validTo: true, withdrawnAt: true } }),
    );
    const fixedEnded = fixed.withdrawnAt !== null || (fixed.validTo !== null && fixed.validTo <= todayDate());
    const task = await system((tx) => tx.task.findUniqueOrThrow({ where: { id: s.taskId }, select: { assigneeUserId: true } }));
    return {
      status: rep.status,
      summaries,
      fixedEnded,
      line: `representation=${rep.status}(${rep.endReason}) return summaries=${summaries} fixed substitute withdrawn=${fixed.withdrawnAt !== null} validTo=${fixed.validTo?.toISOString().slice(0, 10) ?? null} task with ${task.assigneeUserId === s.director ? 'D' : 'S'} | D's roles there before=${s.before} after=${await rolesIn(s.director, s.unitId)}`,
    };
  };
  // Review 09 fixes, part 4 (decision 5): the new role is given before "who is gone" is asked; unmarked.
  it('P9-AD D acting director of C (only role there); S stands in for D; changeHotelDirector(C, D, acting: false)', async () => {
    // Control: D also holds EMP in the hotel, so D never stops working there.
    const c = await setUp(unitD, depD, true);
    const cChanged = await answer(changeHotelDirector(await sa(), fresh(), unitD, { userId: c.director, acting: false }));
    const ca = await after(c);
    // Probe.
    const p = await setUp(unitC, depC, false);
    const changed = await answer(changeHotelDirector(await sa(), fresh(), unitC, { userId: p.director, acting: false }));
    const pa = await after(p);
    const obs = `control (D also EMP): setUp named=${c.named} fixed=${c.fixed} start=${c.started} takeOver=${c.took} changeHotelDirector(acting→permanent)=${cChanged} ${ca.line} | probe (D only LA acting): setUp named=${p.named} fixed=${p.fixed} start=${p.started} takeOver=${p.took} changeHotelDirector(acting→permanent)=${changed} ${pa.line}`;
    out(`P9-AD ${obs}`);
    expect(
      [c.named, c.fixed, c.started, c.took, cChanged, p.named, p.fixed, p.started, p.took, changed].every((x) => x === 'ok') &&
        ca.status === 'ACTIVE' &&
        ca.summaries === 0 &&
        !ca.fixedEnded,
      `control ${obs}`,
    ).toBe(true);
    expect({ status: pa.status, summaries: pa.summaries, fixedEnded: pa.fixedEnded }, `P9-AD ${obs}`).toEqual({
      status: 'ACTIVE',
      summaries: 0,
      fixedEnded: false,
    });
  }, 90_000);
});

// ── P9-LD ────────────────────────────────────────────────────────────────

describe('P9-LD "deactivate now" against the rights page ending the principal\'s last role (deadlock)', () => {
  /** P (employee with an account, EMP in A) made before S (EMP in A); S stands in for P (ACTIVE). */
  const pair = async () => {
    const p = await employeeWithAccount([['EMP', unitA]]);
    const s = await createUser();
    await assignRole(s, 'EMP', unitA);
    clearGrantCache();
    await system((tx) => tx.representation.create({ data: representation(p.userId, s, 'ACTIVE') }));
    return { p, s };
  };
  // Review 09 fixes, part 4 (decision 7): the people lowest id first; unmarked.
  it("P9-LD the holder takes P's account; deactivateNow(P) locks S first and waits for P; the holder then takes S's account", async () => {
    const ctx = await sa();
    // Control: the holder commits without the second step.
    const c = await pair();
    const control = await holdThen(
      [LOCK_USER, [c.p.userId]],
      async () => deactivateNow(ctx, c.p.id, { version: await employeeVersion(c.p.id), reason: REASON }),
      null,
    );
    // Probe.
    const d = await pair();
    const version = await employeeVersion(d.p.id);
    const probe = await holdThen([LOCK_USER, [d.p.userId]], () => deactivateNow(ctx, d.p.id, { version, reason: REASON }), [
      LOCK_USER,
      [d.s],
    ]);
    const obs = `ids: P < S (control)=${c.p.userId < c.s} (probe)=${d.p.userId < d.s} | control (no second step): ${holdLine(control)} employee=${await lifecycleOf(c.p.id)} | probe (holder: P's account, then S's): ${holdLine(probe)} employee=${await lifecycleOf(d.p.id)} account=${await accountStatus(d.p.userId)}`;
    out(`P9-LD ${obs}`);
    expect(control.waited && control.call === 'ok' && probe.waited && d.p.userId < d.s, `control ${obs}`).toBe(true);
    expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P9-LD ${obs}`).toEqual({
      call: false,
      holder: false,
    });
  }, 90_000);
});

// ── P9-HD ────────────────────────────────────────────────────────────────

describe('P9-HD deactivating a department head breaks that order (endHeads writes the account first)', () => {
  /**
   * O (EMP in A) made before H (employee with an account, EMP in A), so the head has the higher id; O stands in for H
   * and H for O; H heads a department with `head`. Changed in the fix round (part 4, decision 7): the review made H
   * first, so its holder (O, then H) played "highest first", the order review 08 had declared. With "lowest first"
   * the holder's O-then-H is that order, and the pair tests what the probe is about: the head's rows written before
   * the people.
   */
  const mutual = async (headOf: string | null) => {
    const o = await createUser();
    await assignRole(o, 'EMP', unitA);
    const h = await employeeWithAccount([['EMP', unitA]]);
    clearGrantCache();
    const headed = headOf
      ? await answer(setDepartmentHead(await sa(), newId(), { unitDepartmentId: headOf, employeeId: h.id, effectiveFrom: today() }))
      : 'no head';
    clearGrantCache();
    await system(async (tx) => {
      await tx.representation.create({ data: representation(o, h.userId, 'ACTIVE') });
      await tx.representation.create({ data: representation(h.userId, o, 'SCHEDULED') });
    });
    return { h, o, headed };
  };
  // Review 09 fixes, part 4 (decision 7): the head rows, then the people lowest id first, then the heads end; unmarked.
  it("P9-HD the holder takes the other person's account; deactivateNow(head) waits; the holder then takes the head's account", async () => {
    const ctx = await sa();
    // Control: the same without the head.
    const c = await mutual(null);
    const control = await holdThen(
      [LOCK_USER, [c.o]],
      async () => deactivateNow(ctx, c.h.id, { version: await employeeVersion(c.h.id), reason: REASON }),
      [LOCK_USER, [c.h.userId]],
    );
    // Probe: H heads a department of A from today.
    const dep = await department(unitA);
    const d = await mutual(dep);
    const version = await employeeVersion(d.h.id);
    const probe = await holdThen([LOCK_USER, [d.o]], () => deactivateNow(ctx, d.h.id, { version, reason: REASON }), [
      LOCK_USER,
      [d.h.userId],
    ]);
    const obs = `ids: head H > other O (control)=${c.h.userId > c.o} (probe)=${d.h.userId > d.o} | control (no head; holder O then H): ${holdLine(control)} employee=${await lifecycleOf(c.h.id)} | probe (H head from today=${d.headed}; holder O then H): ${holdLine(probe)} employee=${await lifecycleOf(d.h.id)}`;
    out(`P9-HD ${obs}`);
    expect(
      control.waited &&
        control.call === 'ok' &&
        !isDatabaseError(control.second) &&
        d.headed === 'ok' &&
        probe.waited &&
        c.h.userId > c.o &&
        d.h.userId > d.o,
      `control ${obs}`,
    ).toBe(true);
    expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P9-HD ${obs}`).toEqual({
      call: false,
      holder: false,
    });
  }, 90_000);
});

// ── P9-SG ────────────────────────────────────────────────────────────────

describe("P9-SG the reminder before a timed sensitive right given by hand ends marks it before the person's lock", () => {
  /** U (EMP in A) holds hr.salary_view in A by hand from now - 1 h to now + 1 h; no reminder sent yet. */
  const ending = async () => {
    const u = await createUser();
    await assignRole(u, 'EMP', unitA);
    clearGrantCache();
    const overrideId = newId();
    await grantRight(await sa(), fresh(), u, overrideId, {
      permissionKey: 'hr.salary_view',
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      recordScope: 'ALL',
      validTo: day(20),
      reason: REASON,
    });
    const now = Date.now();
    await system((tx) =>
      tx.permissionOverride.update({
        where: { id: overrideId },
        data: { validFrom: new Date(now - 3_600_000), validTo: new Date(now + 3_600_000), expiryReminderSentAt: null },
      }),
    );
    clearGrantCache();
    return { u, overrideId };
  };
  const sentAt = async (id: string) =>
    (await system((tx) => tx.permissionOverride.findUniqueOrThrow({ where: { id }, select: { expiryReminderSentAt: true } })))
      .expiryReminderSentAt !== null;
  // Review 09 fixes, part 4 (decision 7): the people before the rows they hold; unmarked.
  it("P9-SG the holder takes U's account; runSensitiveGrantReminders waits; the holder then takes the right's row (revokeRight's order)", async () => {
    // Control: no second step.
    const c = await ending();
    const control = await holdThen([LOCK_USER, [c.u]], () => runSensitiveGrantReminders(), null);
    const cSent = await sentAt(c.overrideId);
    // Probe.
    const d = await ending();
    const probe = await holdThen([LOCK_USER, [d.u]], () => runSensitiveGrantReminders(), [
      'SELECT 1 AS locked FROM permission_overrides WHERE id = $1 FOR UPDATE',
      [d.overrideId],
    ]);
    const dSent = await sentAt(d.overrideId);
    const obs = `control (no second step): ${holdLine(control)} reminder marked=${cSent} | probe (holder: U's account, then the right's row): ${holdLine(probe)} reminder marked=${dSent}`;
    out(`P9-SG ${obs}`);
    expect(control.waited && control.call === 'ok' && cSent && probe.waited, `control ${obs}`).toBe(true);
    expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P9-SG ${obs}`).toEqual({
      call: false,
      holder: false,
    });
  }, 90_000);
});

// ── P9-OD ────────────────────────────────────────────────────────────────

describe('P9-OD a deactivated person can still remove their own unofficial document', () => {
  /** A small PDF uploaded into a personnel document by this account, scanned clean. */
  async function uploadInto(userId: string, documentId: string, title: string) {
    const bytes = Buffer.from(`%PDF-1.7\n% ${title} ${newId()}\n%%EOF\n`);
    const ctx = await as(userId);
    const uploadId = newId();
    const row = await system((tx) =>
      tx.personnelDocument.findUniqueOrThrow({ where: { id: documentId }, select: { documentTypeId: true } }),
    );
    await announceUpload(ctx, uploadId, {
      fileName: `${title}.pdf`,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      target: { recordType: 'PersonnelDocument', recordId: documentId, purpose: 'file' },
      documentTypeId: row.documentTypeId,
      onDuplicate: 'new',
    });
    const file = await uploadContent(ctx, uploadId, bytes);
    await scanUploads();
    return { fileId: file.id, linkId: file.linkId };
  }
  const removedAt = async (id: string) =>
    (await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id }, select: { removedAt: true } }))).removedAt;
  /** P-OU's person (a Super Admin linked to an employee of A with EMP there); with `deny`, not managing their own file. */
  const ownUploader = async (deny: boolean) => {
    const p = await employeeWithAccount([
      ['EMP', unitA],
      ['SA', undefined],
    ]);
    if (deny)
      await system((tx) =>
        tx.permissionOverride.create({
          data: {
            id: newId(),
            userId: p.userId,
            permissionKey: 'hr.personnel_file_manage',
            effect: 'DENY',
            scopeType: 'UNIT',
            scopeUnitId: unitA,
            subjectEmployeeId: p.id,
            reason: REASON,
            grantedById: superAdmin,
          },
        }),
      );
    clearGrantCache();
    const typeId = types['personalunterlage-sonstige'] as string;
    const docs: { id: string; fileId: string; linkId: string }[] = [];
    for (const n of [1, 2]) {
      const id = newId();
      await createOwnDocument(await as(p.userId), id, { documentTypeId: typeId });
      docs.push({ id, ...(await uploadInto(p.userId, id, `Eigenes ${tag} ${counter} ${n}`)) });
    }
    return { p, docs: docs as [(typeof docs)[0], (typeof docs)[0]] };
  };
  // KNOWN-ISSUE: review 09, F-10 (P9-OD)
  it.fails(
    'P9-OD P uploads two own documents; removes the first; is deactivated (keeps the account); removes the second',
    async () => {
      // Probe person: P-OU's set-up, plus a deny of managing their own personnel file, so only the own-upload rule lets them remove.
      const { p, docs } = await ownUploader(true);
      // The deny holds: a document the Super Admin filed in P's record is not P's to remove.
      const filedId = newId();
      await createPersonnelDocument(await sa(), p.id, filedId, {
        documentTypeId: types['personalunterlage-sonstige'] as string,
        visibility: 'EMPLOYEE_VISIBLE',
      });
      const filed = await uploadInto(superAdmin, filedId, `Abgelegt ${tag}`);
      const notOwn = await answer(removeFromRecord(await as(p.userId), filed.fileId, filed.linkId));
      const before = await answer(removeFromRecord(await as(p.userId), docs[0].fileId, docs[0].linkId));
      const beforeRemoved = (await removedAt(docs[0].id)) !== null;
      const off = await answer(deactivateNow(await sa(), p.id, { version: await employeeVersion(p.id), reason: REASON }));
      clearGrantCache();
      const status = await lifecycleOf(p.id);
      const account = await accountStatus(p.userId);
      const removal = await answer(removeFromRecord(await as(p.userId), docs[1].fileId, docs[1].linkId));
      const stillThere = (await removedAt(docs[1].id)) === null;
      // Print only: P-OU's set-up as it is (a Super Admin manages every personnel file, their own included).
      const plain = await ownUploader(false);
      const plainOff = await answer(deactivateNow(await sa(), plain.p.id, { version: await employeeVersion(plain.p.id), reason: REASON }));
      clearGrantCache();
      const plainRemoval = await answer(removeFromRecord(await as(plain.p.userId), plain.docs[1].fileId, plain.docs[1].linkId));
      const obs = `control: with the deny, removal of a document the SA filed in P's record=${notOwn} | removal of the first own document before the deactivation=${before} removed=${beforeRemoved} | deactivateNow=${off} employee=${status} account=${account} | removal of the second after=${removal} document removedAt still null=${stillThere} | print only, P-OU's set-up without the deny (the SA manages files): deactivateNow=${plainOff} removal after=${plainRemoval}`;
      out(`P9-OD ${obs}`);
      expect(
        notOwn !== 'ok' && before === 'ok' && beforeRemoved && off === 'ok' && status === 'DEACTIVATED' && account === 'ACTIVE',
        `control ${obs}`,
      ).toBe(true);
      expect({ refused: removal !== 'ok', stillThere }, `P9-OD ${obs}`).toEqual({ refused: true, stillThere: true });
    },
    90_000,
  );
});

// ── P9-SP ────────────────────────────────────────────────────────────────

describe('P9-SP the substitute picker can leave out a colleague of the hotel', () => {
  it('P9-SP P and colleague C ("Zz …") in A; 31 Super Admins "Aa 01" … "Aa 31"; the picker without and with a search', async () => {
    const p = await employeeWithAccount([['EMP', unitA]]);
    const c = await createUser();
    await assignRole(c, 'EMP', unitA);
    const cName = `Zz Kollegin ${tag}`;
    await system((tx) => tx.user.update({ where: { id: c }, data: { displayName: cName } }));
    const admins: string[] = [];
    for (let i = 1; i <= 31; i += 1) {
      const admin = await createUser();
      admins.push(admin);
      await assignRole(admin, 'SA');
      await system((tx) => tx.user.update({ where: { id: admin }, data: { displayName: `Aa ${String(i).padStart(2, '0')}` } }));
    }
    clearGrantCache();
    const all = await substituteCandidates(await sa(), p.id, null);
    const searched = await substituteCandidates(await sa(), p.id, cName);
    // Review 09 fixes, part 0: the 31 accounts are switched off again, so no later file meets them in the shared
    // database (the review's probe left them; review 07's picker test then failed on every run, F-06).
    await system((tx) => tx.user.updateMany({ where: { id: { in: admins } }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } }));
    const obs = `picker without a search: ${all.length} offered, C among them=${all.some((r) => r.userId === c)}, first=${all[0]?.name} last=${all.at(-1)?.name} | control, search "${cName}": ${searched.length} offered, C among them=${searched.some((r) => r.userId === c)}`;
    out(`P9-SP ${obs}`);
    expect(
      searched.some((r) => r.userId === c),
      `control ${obs}`,
    ).toBe(true);
    expect(
      all.some((r) => r.userId === c),
      `P9-SP ${obs}`,
    ).toBe(true);
  }, 120_000);
});
