// Review 07 fixes, part 5 (F-08, decision 7; AGENT.md §6): every rule of who may read or write salary, bank
// details, the personnel file, onboarding, offboarding and representation, asked by a reader of two hotels
// (`readerOfTwoHotels`: director of hotel B who also works in hotel A) next to a reader of one hotel (director
// of B only). Both must give the same answer, for a person whose home is A (the directorship in B gives nothing
// there, and the employee profile in A opens nothing) and for one whose home is B (the control: B's director
// may). Reviews 03 and 04 found their defects only with this kind of reader.
// Review 08, F-08 (decision 7): both readers hold the salary and bank rights (and accounts management) in hotel B by
// hand, so those rows can fail; the onboarding item is a real one; the functions the review named are asked too
// (a personnel document read and changed, finishing onboarding, "deactivate now", cancelling an exit, reactivation,
// ending and extending a representation, a fixed substitute, the substitute picker); and in B every row must be
// allowed for the readers, so no row is one that cannot fail.
// Review 09 fixes, part 5 (F-13): the exit and "deactivate now" are asked for people whose account holds a role in
// hotel B only, so the area check over the account lets both readers through and only the home-hotel rule refuses
// them in A (with the account in A the area check refused them as well, so the row could not fail on that rule).
// The payroll office's certificate is asked too, with `payroll.documents_upload` given by hand in hotel B and the
// module switched on in both hotels.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
  announceUpload,
  uploadContent,
  cancelExit,
  deactivateNow,
  endRepresentation,
  extendRepresentation,
  fileCertificate,
  finishOnboarding,
  grantRight,
  personnelDocument,
  reactivateEmployee,
  setFixedSubstitute,
  substituteCandidates,
  updatePersonnelDocument,
  AppError,
  buildAuthContext,
  changeBank,
  changeSalary,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  disconnectDb,
  getEmployee,
  linkAccount,
  markOnboardingItem,
  newId,
  offboardingOf,
  onboardingOf,
  personnelFile,
  representationOf,
  revealBank,
  setExitDate,
  setUnitDepartment,
  startRepresentation,
  type AuthContext,
  type CreateEmployeeInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, readerOfTwoHotels, system } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let depA: string;
let depB: string;
let functionId: string;
let superAdmin: string;
let personnelType: string;
let counter = 0;
const as = (userId: string) => buildAuthContext(userId);
const sa = () => as(superAdmin);

/** An IBAN with correct check digits (ISO 13616). */
function iban(n: number): string {
  const bban = `37040044${String(n).padStart(10, '0')}`;
  const digits = `${bban}DE00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `DE${String(98 - rest).padStart(2, '0')}${bban}`;
}

/** A person whose home is `home`, who also works in the other hotel, with an account, a salary and bank details. */
async function personHomedIn(home: 'A' | 'B', options: { accountInOther?: boolean; accountOnlyInB?: boolean } = {}) {
  counter += 1;
  const [unitId, unitDepartmentId, other, otherDepartment] = home === 'A' ? [unitA, depA, unitB, depB] : [unitB, depB, unitA, depA];
  const input: CreateEmployeeInput = {
    employeeNumber: `R7Z-${tag}-${counter}`,
    firstName: 'Zora',
    lastName: `Zweihaus ${counter}`,
    email: `zora-${newId()}@example.test`,
    phone: '+49 331 555 7272',
    entryDate: day(-200),
    unitId,
    unitDepartmentId,
    functionValueId: functionId,
  };
  const employee = await createEmployee(await sa(), newId(), input);
  await addAssignment(await sa(), employee.id, newId(), {
    unitId: other,
    unitDepartmentId: otherDepartment,
    functionValueId: functionId,
    effectiveFrom: day(-10),
  });
  const account = await createUser();
  if (options.accountOnlyInB) await assignRole(account, 'EMP', unitB);
  else {
    await assignRole(account, 'EMP', unitId);
    // Review 08: an account with a role only in the home hotel, for the rows the area check of the exit decides.
    if (options.accountInOther !== false) await assignRole(account, 'EMP', other);
  }
  await linkAccount(await sa(), employee.id, { version: (await getEmployee(await sa(), employee.id)).version, userId: account });
  await changeSalary(await sa(), employee.id, newId(), { effectiveFrom: day(-200), monthlyGrossCents: 310_000 });
  await changeBank(await sa(), employee.id, newId(), { accountHolder: 'Zora Zweihaus', iban: iban(800 + counter) });
  const colleague = await createUser();
  await assignRole(colleague, 'EMP', unitId);
  clearGrantCache();
  return { id: employee.id, colleague, account };
}

const versionOf = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;

/** What the reader may read in the six areas, as plain answers. */
async function reads(ctx: AuthContext, employeeId: string): Promise<Record<string, string>> {
  const record = await getEmployee(ctx, employeeId).then(
    (detail) => detail,
    (error: unknown) => code(error),
  );
  const field = <T>(pick: (detail: Exclude<typeof record, string>) => T) => (typeof record === 'string' ? record : String(pick(record)));
  return {
    'salary shown': field((d) => d.salary.current !== null),
    'salary may edit': field((d) => d.may.editSalary),
    'bank holder shown': field((d) => d.bank?.holder !== null && d.bank?.holder !== undefined),
    'bank may reveal': field((d) => d.may.revealBank),
    'bank revealed': await answer(revealBank(ctx, employeeId)),
    'personnel file': await answer(personnelFile(ctx, employeeId)),
    'personnel file may': field((d) => d.may.personnelFile),
    onboarding: await onboardingOf(ctx, employeeId).then(
      (page) => (page.managedElsewhere ? 'managed elsewhere' : `may finish ${page.may.finish}`),
      code,
    ),
    offboarding: await offboardingOf(ctx, employeeId).then(
      (page) => (page.managedElsewhere ? 'managed elsewhere' : `may deactivate now ${page.may.deactivateNow}`),
      code,
    ),
    'exit may': field((d) => d.may.exit),
    representation: await representationOf(ctx, employeeId).then((page) => (page.managedElsewhere ? 'managed elsewhere' : 'shown'), code),
    'representation may': field((d) => d.may.representation),
    // Review 08, F-08: a personnel document's own read, and the substitute picker.
    'personnel document read': await answer(personnelDocument(ctx, await documentOf(employeeId))),
    'substitute picker': await answer(substituteCandidates(ctx, employeeId, null)),
  };
}

/** A personnel document of the person, made by the Super Admin (once per person). */
const documents = new Map<string, string>();
async function documentOf(employeeId: string): Promise<string> {
  const known = documents.get(employeeId);
  if (known) return known;
  const id = newId();
  const ctx = await sa();
  await createPersonnelDocument(ctx, employeeId, id, { documentTypeId: personnelType, visibility: 'EMPLOYEE_VISIBLE' });
  // Its file, through the ordinary upload: a document whose file never arrived is not shown.
  const bytes = Buffer.from(`%PDF-1.7\n% zweihaus ${id}\n%%EOF\n`);
  const uploadId = newId();
  await announceUpload(ctx, uploadId, {
    fileName: 'Zweihaus.pdf',
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    target: { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' },
    documentTypeId: personnelType,
    onDuplicate: 'new',
  });
  await uploadContent(ctx, uploadId, bytes);
  await scanUploads();
  documents.set(employeeId, id);
  return id;
}
const documentVersion = async (id: string) =>
  (await system((tx) => tx.personnelDocument.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
/** A representation of the person, started by the Super Admin; its id and version. */
async function representationFor(person: { id: string; colleague: string }) {
  const id = newId();
  await startRepresentation(await sa(), id, {
    employeeId: person.id,
    substituteUserId: person.colleague,
    startsAt: new Date().toISOString(),
    endsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
  });
  const row = await system((tx) => tx.representation.findUniqueOrThrow({ where: { id }, select: { version: true } }));
  return { id, version: row.version };
}

/** What the reader may change in the six areas, each on a person of its own so no change meets another. */
async function writes(reader: string, home: 'A' | 'B'): Promise<Record<string, string>> {
  const ctx = async () => {
    clearGrantCache();
    return as(reader);
  };
  const salary = await personHomedIn(home);
  const bank = await personHomedIn(home);
  const file = await personHomedIn(home);
  const fileChange = await personHomedIn(home);
  const onboarding = await personHomedIn(home);
  const finishing = await personHomedIn(home);
  // The exit's rows (review 09 fixes, part 5): an account with a role in B only, which both readers may manage, so
  // the area check lets them through and in A only the home-hotel rule refuses.
  const exit = await personHomedIn(home, { accountOnlyInB: true });
  const deactivate = await personHomedIn(home, { accountOnlyInB: true });
  const certificate = await personHomedIn(home);
  const cancel = await personHomedIn(home, { accountInOther: false });
  const reactivate = await personHomedIn(home, { accountInOther: false });
  const representation = await personHomedIn(home);
  const ending = await personHomedIn(home);
  const extending = await personHomedIn(home);
  const fixed = await personHomedIn(home);
  await setExitDate(await sa(), cancel.id, { version: await versionOf(cancel.id), exitDate: day(40) });
  await deactivateNow(await sa(), reactivate.id, { version: await versionOf(reactivate.id), reason: 'Probe' });
  const toEnd = await representationFor(ending);
  const toExtend = await representationFor(extending);
  const document = await documentOf(fileChange.id);
  return {
    salary: await answer(changeSalary(await ctx(), salary.id, newId(), { effectiveFrom: day(5), monthlyGrossCents: 320_000 })),
    bank: await answer(
      changeBank(await ctx(), bank.id, newId(), { effectiveFrom: day(5), accountHolder: 'Zora Zweihaus', iban: iban(900 + counter) }),
    ),
    'personnel document': await answer(
      createPersonnelDocument(await ctx(), file.id, newId(), { documentTypeId: personnelType, visibility: 'EMPLOYEE_VISIBLE' }),
    ),
    'personnel document change': await answer(
      updatePersonnelDocument(await ctx(), document, { version: await documentVersion(document), official: true }),
    ),
    onboarding: await answer(
      markOnboardingItem(await ctx(), onboarding.id, 'role', { version: await versionOf(onboarding.id), reason: 'Nicht nötig' }),
    ),
    'finish onboarding': await answer(finishOnboarding(await ctx(), finishing.id, { version: await versionOf(finishing.id) })),
    exit: await answer(setExitDate(await ctx(), exit.id, { version: await versionOf(exit.id), exitDate: day(40) })),
    'deactivate now': await answer(deactivateNow(await ctx(), deactivate.id, { version: await versionOf(deactivate.id), reason: 'Probe' })),
    'cancel exit': await answer(cancelExit(await ctx(), cancel.id, { version: await versionOf(cancel.id) })),
    reactivate: await answer(reactivateEmployee(await ctx(), reactivate.id, { version: await versionOf(reactivate.id), reason: 'Probe' })),
    representation: await answer(
      startRepresentation(await ctx(), newId(), {
        employeeId: representation.id,
        substituteUserId: representation.colleague,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      }),
    ),
    'end representation': await answer(endRepresentation(await ctx(), toEnd.id, { version: toEnd.version })),
    'extend representation': await answer(
      extendRepresentation(await ctx(), toExtend.id, {
        version: toExtend.version,
        endsAt: new Date(Date.now() + 9 * 86_400_000).toISOString(),
      }),
    ),
    'fixed substitute': await answer(
      setFixedSubstitute(await ctx(), newId(), {
        employeeId: fixed.id,
        substituteUserId: fixed.colleague,
        validFrom: day(0),
        coversTasksAndApprovals: true,
      }),
    ),
    certificate: await answer(fileCertificate(await ctx(), certificate.id, newId())),
  };
}

/** Review 08, F-08 (decision 7): the rights of salary, bank details and accounts, given by hand in hotel B. */
const HAND_GIVEN = ['hr.salary_view', 'hr.salary_edit', 'hr.bank_view', 'hr.bank_edit', 'admin.users_manage', 'payroll.documents_upload'];
async function giveHandRights(userId: string) {
  for (const key of HAND_GIVEN)
    await grantRight(await sa(), { stepUpAt: new Date() }, userId, newId(), {
      permissionKey: key,
      effect: 'GRANT',
      scopeType: 'UNIT',
      scopeUnitId: unitB,
      recordScope: 'ALL',
      validTo: day(20),
      reason: 'Review 08, F-08',
    });
  clearGrantCache();
}
/** The two readers of the tests: a director of B who works in A, and a director of B alone, both with the hand rights. */
async function readers() {
  const twoHotels = await readerOfTwoHotels(unitB, unitA);
  const oneHotel = await createUser();
  await assignRole(oneHotel, 'LA', unitB);
  clearGrantCache();
  await giveHandRights(twoHotels);
  await giveHandRights(oneHotel);
  return { twoHotels, oneHotel };
}

const refusals = ['NOT_FOUND', 'PERMISSION_DENIED', 'RECORD_OUT_OF_SCOPE', 'false', 'managed elsewhere'];
/**
 * Refused or allowed. The code of a refusal may differ by rule R-19: a hotel outside the reader's area answers
 * "not found", one where they hold a role but not the right answers "permission denied".
 */
const outcome = (answers: Record<string, string>) =>
  Object.fromEntries(Object.entries(answers).map(([what, value]) => [what, refusals.includes(value) ? 'refused' : value]));
/** The Representation tab is offered to who keeps substitutes anywhere; it then says "managed by the home hotel" (F-22). */
const OFFERED_THEN_ELSEWHERE = new Set(['representation may']);

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('RZA');
  unitB = await createUnit('RZB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `Z${tag}`.toUpperCase().slice(0, 10), name: `Zweihaus ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  depB = (await setUnitDepartment(await sa(), unitB, department.id, true)).inUnit?.unitDepartmentId as string;
  // The certificate's module (live from step 9), switched on for the test in both hotels.
  await moduleLive(unitA, ['payroll'], superAdmin);
  await moduleLive(unitB, ['payroll'], superAdmin);
  personnelType = (
    await system((tx) =>
      tx.masterValue.findFirstOrThrow({
        where: { listKey: 'document-type', unitId: null, code: 'personalunterlage-sonstige' },
        select: { id: true },
      }),
    )
  ).id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('readers of two hotels in salary, bank details, the personnel file, onboarding, offboarding and representation (review 07, F-08)', () => {
  it('reading: the director of B who also works in A sees in A what the director of B alone sees, and nothing of the home hotel A', async () => {
    const { twoHotels, oneHotel } = await readers();
    const homeA = await personHomedIn('A');
    const homeB = await personHomedIn('B');
    const twoOnA = await reads(await as(twoHotels), homeA.id);
    expect(outcome(twoOnA)).toEqual(outcome(await reads(await as(oneHotel), homeA.id)));
    for (const [what, value] of Object.entries(twoOnA))
      if (!OFFERED_THEN_ELSEWHERE.has(what)) expect(refusals, `${what}: ${value}`).toContain(value);
    // Control: in B, the person's home, both readers have the director's reach, alike.
    const twoOnB = await reads(await as(twoHotels), homeB.id);
    expect(outcome(twoOnB)).toEqual(outcome(await reads(await as(oneHotel), homeB.id)));
    expect(twoOnB).toMatchObject({
      'personnel file': 'ok',
      'exit may': 'true',
      representation: 'shown',
      onboarding: expect.stringMatching(/^may finish/),
    });
    // Review 08, F-08: every row is allowed in B, so none of them is one that cannot fail.
    for (const [what, value] of Object.entries(twoOnB)) expect(refusals, `${what}: ${value}`).not.toContain(value);
  });

  it('writing: the same reader changes nothing in A and what the director may in B, as the director of B alone', async () => {
    const { twoHotels, oneHotel } = await readers();
    const twoOnA = await writes(twoHotels, 'A');
    expect(outcome(twoOnA)).toEqual(outcome(await writes(oneHotel, 'A')));
    for (const [what, value] of Object.entries(twoOnA)) expect(refusals, `${what}: ${value}`).toContain(value);
    // Review 09 fixes, part 5: in A the exit and "deactivate now" are refused by the home-hotel rule itself.
    expect({ exit: twoOnA.exit, 'deactivate now': twoOnA['deactivate now'] }).toEqual({
      exit: 'RECORD_OUT_OF_SCOPE',
      'deactivate now': 'RECORD_OUT_OF_SCOPE',
    });
    // Control: in B both readers may do the same, and every row passes the rights check (review 08, F-08): an
    // answer past it (a checklist still open, say) is not a refusal.
    const twoOnB = await writes(twoHotels, 'B');
    expect(outcome(twoOnB)).toEqual(outcome(await writes(oneHotel, 'B')));
    for (const [what, value] of Object.entries(twoOnB)) expect(refusals, `${what}: ${value}`).not.toContain(value);
    expect(twoOnB).toMatchObject({
      salary: 'ok',
      bank: 'ok',
      'personnel document': 'ok',
      exit: 'ok',
      'deactivate now': 'ok',
      representation: 'ok',
      certificate: 'ok',
    });
  });
});
