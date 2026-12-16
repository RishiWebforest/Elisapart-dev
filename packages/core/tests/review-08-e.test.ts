// Review 08, probes of file E (docs/reviews/2026-12-03-review-08-review-07-fixes-and-step-5.md, appendix; the
// review's `zzr8-g.test.ts`): the review 07 round: three deadlocks around the person's lock (the deterministic hold, `holdThen` in `src/testing`), the person export's reminders. P-LX, P-PW, P-MR, P-EX.
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 08 decision 12);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  askToConfirm,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  deactivateAccount,
  deactivateNow,
  disconnectDb,
  exportContent,
  fireDueReminders,
  newId,
  requestPersonExport,
  runExport,
  setUnitDepartment,
  uploadContent,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { completePasswordReset, requestPasswordReset, sendAccountMail } from '../src/modules/auth/tokens.service';
import { sentMail } from '../src/platform/mail/transport';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, scanUploads } from '../src/testing';
import { holdLine, holdThen } from '../src/testing/hold';
import { assignRole, createUnit, createUser, createUserWithPassword, dayFromToday, functionValues, system } from './helpers';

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
  const text = (e.message ?? String(error)).replace(/\s+/g, ' ');
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : `${text.slice(0, 120)}${text.length > 120 ? ` … ${text.slice(-160)}` : ''}`}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** A database error (the brief): anything that is not an AppError, and the codes 40P01 and 40001. */
const isDbError = (line: string) =>
  line.startsWith('non-app-error') || line.startsWith('db-error') || /40P01|40001|P2034|deadlock/i.test(line);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 probe r8g' };
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const REASON = 'Review 08 probe';

let unitA: string; // ZYQ
let depA: string;
let functionId: string;
let superAdmin: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZR8G-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Acht G ${counter}`,
  email: `zr8g-${newId()}@example.test`,
  phone: '+49 331 555 9809',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
async function employeeWithAccount(roles: [string, string][]) {
  const made = await createEmployee(await sa(), newId(), person());
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: made.id } }));
  clearGrantCache();
  return { id: made.id, userId };
}
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
const accountStatus = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { status: true } }))).status;

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZYQ');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZYR', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  const made = await createDepartment(await sa(), newId(), { code: `W${tag}`.toUpperCase().slice(0, 10), name: `Abteilung W ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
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

// ── P-LX ─────────────────────────────────────────────────────────────────

describe("P-LX the exit writes role rows before the person's lock (deadlock)", () => {
  it("P-LX the holder takes P's account row; deactivateNow waits; the holder then updates P's role row", async () => {
    // Control: the holder commits without the update.
    const c = await employeeWithAccount([['EMP', unitA]]);
    const cCtx = await sa();
    const cVersion = await employeeVersion(c.id);
    const control = await holdThen(
      [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [c.userId]],
      () => deactivateNow(cCtx, c.id, { version: cVersion, reason: REASON }),
      null,
    );
    // Probe.
    const p = await employeeWithAccount([['EMP', unitA]]);
    const ra1 = (
      await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: p.userId, scopeUnitId: unitA }, select: { id: true } }))
    ).id;
    const ctx = await sa();
    const version = await employeeVersion(p.id);
    const probe = await holdThen(
      [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [p.userId]],
      () => deactivateNow(ctx, p.id, { version, reason: REASON }),
      [`UPDATE role_assignments SET ended_at = now() WHERE id = $1`, [ra1]],
    );
    const obs = `control (no update): ${holdLine(control)} account=${await accountStatus(c.userId)} | probe (holder: users row of P, then UPDATE role_assignments RA1): ${holdLine(probe)} account=${await accountStatus(p.userId)}`;
    out(`P-LX ${obs}`);
    expect(control.waited && control.call === 'ok' && control.first.startsWith('ok') && probe.waited, `control ${obs}`).toBe(true);
    expect({ call: isDbError(probe.call), holder: isDbError(probe.second) }, `P-LX ${obs}`).toEqual({ call: false, holder: false });
  }, 90_000);
});

// ── P-PW ─────────────────────────────────────────────────────────────────

describe('P-PW password sign-in against a password reset (deadlock, new pair)', () => {
  // Changed in the fix round (part 4): the probe played the reset (password row, then the account) against a real
  // sign-in, so it could not pass once the reset was fixed, whatever the sign-in did. Now the real reset is the call and
  // the holder plays the sign-in in its order since review 07 (the account, then the password row): the old reset wrote
  // the password row first and met the holder in a deadlock; the fixed one waits for the account first.
  it("P-PW the holder takes U's account row (as the sign-in does first); the reset waits; the holder then writes U's password row", async () => {
    const password = 'correct horse battery r8g';
    const fresh = 'a new horse battery r8g';
    const linkFor = async (user: { id: string; email: string }) => {
      await requestPasswordReset({ email: user.email, client });
      await sendAccountMail({ kind: 'PASSWORD_RESET', userId: user.id });
      return /#token=([A-Za-z0-9_-]+)/.exec(sentMail.at(-1)?.text ?? '')?.[1] as string;
    };
    // Control: the holder commits after its first statement.
    const cu = await createUserWithPassword(password);
    const cToken = await linkFor(cu);
    const control = await holdThen(
      [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [cu.id]],
      () => completePasswordReset({ token: cToken, password: fresh, passwordRepeat: fresh, client }),
      null,
    );
    // Probe.
    const u = await createUserWithPassword(password);
    const token = await linkFor(u);
    const probe = await holdThen(
      [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [u.id]],
      () => completePasswordReset({ token, password: fresh, passwordRepeat: fresh, client }),
      [`UPDATE password_credentials SET changed_at = changed_at WHERE user_id = $1`, [u.id]],
    );
    const obs = `control (holder commits after the account row): ${holdLine(control)} | probe (holder: account row, then password row): ${holdLine(probe)}`;
    out(`P-PW ${obs}`);
    expect(control.waited && control.call === 'ok' && control.first === 'ok rows=1' && probe.waited, `control ${obs}`).toBe(true);
    expect({ call: isDbError(probe.call), holder: isDbError(probe.second), answer: probe.call }, `P-PW ${obs}`).toEqual({
      call: false,
      holder: false,
      answer: 'ok',
    });
  }, 90_000);
});

// ── P-MR ─────────────────────────────────────────────────────────────────

describe('P-MR two people who stand in for each other, deactivated at the same moment (deadlock)', () => {
  /** R1: principal P2, substitute P1, ACTIVE. R2: principal P1, substitute P2, SCHEDULED for next month. Both EMP in A. */
  const mutual = async () => {
    const p1 = await createUser();
    const p2 = await createUser();
    await assignRole(p1, 'EMP', unitA);
    await assignRole(p2, 'EMP', unitA);
    clearGrantCache();
    const now = new Date();
    const r1 = newId();
    const r2 = newId();
    await system(async (tx) => {
      await tx.representation.create({
        data: {
          id: r1,
          unitId: unitA,
          principalUserId: p2,
          substituteUserId: p1,
          startsAt: new Date(now.getTime() - 60_000),
          endsAt: new Date(now.getTime() + 86_400_000),
          status: 'ACTIVE',
          activatedAt: now,
        },
      });
      await tx.representation.create({
        data: {
          id: r2,
          unitId: unitA,
          principalUserId: p1,
          substituteUserId: p2,
          startsAt: new Date(now.getTime() + 30 * 86_400_000),
          endsAt: new Date(now.getTime() + 35 * 86_400_000),
          status: 'SCHEDULED',
        },
      });
    });
    return { p1, p2, r1, r2 };
  };
  const statuses = async (m: Awaited<ReturnType<typeof mutual>>) => {
    const rows = await system((tx) =>
      tx.representation.findMany({ where: { id: { in: [m.r1, m.r2] } }, select: { id: true, status: true } }),
    );
    return `R1=${rows.find((r) => r.id === m.r1)?.status} R2=${rows.find((r) => r.id === m.r2)?.status} P1=${await accountStatus(m.p1)} P2=${await accountStatus(m.p2)}`;
  };
  // Review 09 decision 7: the person's lock takes the lowest id first everywhere, so the holder plays that order (P1, the
  // lower id, then P2); review 08's holder played "highest first" (P2, then P1). The expectation is unchanged.
  // KNOWN-ISSUE: review 09, F-09 (P-MR)
  it.fails(
    "P-MR deterministic: the holder takes P1's account row (lowest id first); deactivateAccount(P1) waits; the holder then takes P2's; and up to 8 rounds of both at once",
    async () => {
      const ctx = await sa();
      // Control: the holder commits without the second lock.
      const c = await mutual();
      const control = await holdThen(
        [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [c.p1]],
        () => deactivateAccount(ctx, c.p1, { reason: REASON }),
        null,
      );
      const cState = await statuses(c);
      // Probe, deterministic.
      const d = await mutual();
      const probe = await holdThen(
        [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [d.p1]],
        () => deactivateAccount(ctx, d.p1, { reason: REASON }),
        [`SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE`, [d.p2]],
      );
      const dState = await statuses(d);
      // Real calls: both deactivations at once.
      const outcomes: string[] = [];
      let dbRounds = 0;
      let rounds = 0;
      for (; rounds < 8;) {
        const m = await mutual();
        const both = await Promise.all([
          answer(deactivateAccount(ctx, m.p1, { reason: REASON })),
          answer(deactivateAccount(ctx, m.p2, { reason: REASON })),
        ]);
        rounds += 1;
        outcomes.push(both.join(' + '));
        if (both.some(isDbError)) {
          dbRounds += 1;
          break;
        }
      }
      const obs = `ids: P1 < P2=${d.p1 < d.p2} | control (no second lock): ${holdLine(control)} ${cState} | probe (holder: P1, then P2): ${holdLine(probe)} ${dState} | real calls: rounds=${rounds} roundsWithDbError=${dbRounds} outcomes=${JSON.stringify([...new Set(outcomes)])}`;
      out(`P-MR ${obs}`);
      expect(control.waited && control.call === 'ok' && probe.waited && d.p1 < d.p2, `control ${obs}`).toBe(true);
      expect({ call: isDbError(probe.call), holder: isDbError(probe.second), realRounds: dbRounds }, `P-MR ${obs}`).toEqual({
        call: false,
        holder: false,
        realRounds: 0,
      });
    },
    120_000,
  );
});

// ── P-EX ─────────────────────────────────────────────────────────────────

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
async function documentFor(employeeId: string, typeId: string, visibility: 'INTERNAL' | 'EMPLOYEE_VISIBLE', name: string) {
  const id = newId();
  await createPersonnelDocument(await sa(), employeeId, id, { documentTypeId: typeId, visibility });
  const file = await put(superAdmin, { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' }, pdf(name), name, {
    documentTypeId: typeId,
  });
  await scanUploads();
  return { id, fileId: file.id };
}
async function exportOf(subject: string) {
  const exportId = newId();
  const requested = await answer(
    requestPersonExport(await sa(), subject, exportId, { parts: ['messages'], tableFormat: 'CSV', reason: 'Auskunft' }),
  );
  if (requested !== 'ok') return { requested, ran: 'not run', all: '', files: [] as string[] };
  const ran = await runExport({ jobId: exportId }).then(
    (r) => r.state,
    (error: unknown) => code(error),
  );
  const files = unzipSync(new Uint8Array((await exportContent(await sa(), exportId)).bytes));
  const all = Object.values(files)
    .map((bytes) => strFromU8(bytes))
    .join('\n');
  return { requested, ran, all, files: Object.keys(files) };
}
const linesWith = (all: string, pattern: RegExp | string) =>
  all
    .split('\n')
    .filter((l) => (typeof pattern === 'string' ? l.includes(pattern) : pattern.test(l)))
    .map((l) => l.slice(0, 160));

describe("P-EX the person export's messages and the reminders about another person's personnel document (F-14)", () => {
  it("P-EX Y is asked to confirm X's personnel document with a deadline in 3 days; the reminders before and after it; exports of Y and SA", async () => {
    const x = await createEmployee(await sa(), newId(), person());
    const docTitle = `Fremdakte8-${tag}`;
    const doc = await documentFor(x.id, types['personalunterlage-sonstige'] as string, 'EMPLOYEE_VISIBLE', `${docTitle}.pdf`);
    const y = await employeeWithAccount([['LA', unitA]]);
    const dueAt = new Date(Date.now() + 3 * 86_400_000);
    const asked = await answer(askToConfirm(await sa(), doc.fileId, { userIds: [y.userId], dueAt: dueAt.toISOString() }));
    const ack = await system((tx) =>
      tx.acknowledgment.findFirst({ where: { entityType: 'File', entityId: doc.fileId, userId: y.userId }, select: { id: true } }),
    );
    if (!ack) throw new Error(`setup: no request (ask ${asked})`);
    const planned = await system((tx) =>
      tx.reminder.findMany({
        where: { entityType: 'Acknowledgment', entityId: ack.id },
        select: { purpose: true },
        orderBy: { fireAt: 'asc' },
      }),
    );
    const only = { entityType: 'Acknowledgment', entityId: ack.id };
    const before = await fireDueReminders({ now: new Date(dueAt.getTime() - 60_000), only });
    const after = await fireDueReminders({ now: new Date(dueAt.getTime() + 60_000), only });
    await deliverNotifications();
    const notes = (userId: string) =>
      system((tx) =>
        tx.notification.findMany({
          where: { recipientUserId: userId, entityId: { in: [doc.fileId, ack.id] } },
          select: { eventTypeKey: true, entityType: true },
          orderBy: { createdAt: 'asc' },
        }),
      );
    const yNotes = (await notes(y.userId)).map((n) => `${n.eventTypeKey}(${n.entityType})`);
    const saNotes = (await notes(superAdmin)).map((n) => `${n.eventTypeKey}(${n.entityType})`);
    const yExport = await exportOf(y.userId);
    const saExport = await exportOf(superAdmin);
    const replacement = /Personalunterlage einer anderen Person|Another person's personnel document/;
    const yReplaced = linesWith(yExport.all, replacement);
    const yTitle = linesWith(yExport.all, docTitle);
    const saTitle = linesWith(saExport.all, docTitle);
    const obs = `ask=${asked} reminders planned=${planned.map((r) => r.purpose).join(',')} fired before the deadline=${JSON.stringify(before)} after it=${JSON.stringify(after)} | messages to Y=${yNotes.join(',')} to SA=${saNotes.join(',')} | export Y: ${yExport.requested}/${yExport.ran} control lines with the replacement text=${JSON.stringify(yReplaced)} lines with the title=${JSON.stringify(yTitle)} | export SA: ${saExport.requested}/${saExport.ran} lines with the title=${JSON.stringify(saTitle)}`;
    out(`P-EX ${obs}`);
    expect(
      asked === 'ok' &&
        before.sent >= 1 &&
        after.sent >= 1 &&
        yNotes.some((n) => n.startsWith('acknowledgments.requested')) &&
        yNotes.some((n) => n.startsWith('acknowledgments.due')) &&
        saNotes.some((n) => n.startsWith('acknowledgments.missed')) &&
        yExport.requested === 'ok' &&
        saExport.requested === 'ok' &&
        yReplaced.length >= 1,
      `control ${obs}`,
    ).toBe(true);
    expect({ y: yTitle.length, sa: saTitle.length }, `P-EX ${obs}`).toEqual({ y: 0, sa: 0 });
  }, 120_000);
});
