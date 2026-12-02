// Review 07 fixes, part 5 (F-08, decision 7; AGENT.md §2): every rule of who may read or write salary, bank
// details, the personnel file, onboarding, offboarding and representation, asked by a reader of two hotels
// (`readerOfTwoHotels`: director of hotel B who also works in hotel A) next to a reader of one hotel (director
// of B only). Both must give the same answer, for a person whose home is A (the directorship in B gives nothing
// there, and the employee profile in A opens nothing) and for one whose home is B (the control: B's director
// may). Reviews 03 and 04 found their defects only with this kind of reader.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAssignment,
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
import { assignRole, createUnit, createUser, dayFromToday, functionValues, readerOfTwoHotels, system } from './helpers';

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
async function personHomedIn(home: 'A' | 'B') {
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
  await assignRole(account, 'EMP', unitId);
  await assignRole(account, 'EMP', other);
  await linkAccount(await sa(), employee.id, { version: (await getEmployee(await sa(), employee.id)).version, userId: account });
  await changeSalary(await sa(), employee.id, newId(), { effectiveFrom: day(-200), monthlyGrossCents: 310_000 });
  await changeBank(await sa(), employee.id, newId(), { accountHolder: 'Zora Zweihaus', iban: iban(800 + counter) });
  const colleague = await createUser();
  await assignRole(colleague, 'EMP', unitId);
  clearGrantCache();
  return { id: employee.id, colleague };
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
  };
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
  const onboarding = await personHomedIn(home);
  const exit = await personHomedIn(home);
  const representation = await personHomedIn(home);
  return {
    salary: await answer(changeSalary(await ctx(), salary.id, newId(), { effectiveFrom: day(5), monthlyGrossCents: 320_000 })),
    bank: await answer(
      changeBank(await ctx(), bank.id, newId(), { effectiveFrom: day(5), accountHolder: 'Zora Zweihaus', iban: iban(900 + counter) }),
    ),
    'personnel document': await answer(
      createPersonnelDocument(await ctx(), file.id, newId(), { documentTypeId: personnelType, visibility: 'EMPLOYEE_VISIBLE' }),
    ),
    onboarding: await answer(
      markOnboardingItem(await ctx(), onboarding.id, 'documents', { version: await versionOf(onboarding.id), reason: 'Nicht nötig' }),
    ),
    exit: await answer(setExitDate(await ctx(), exit.id, { version: await versionOf(exit.id), exitDate: day(40) })),
    representation: await answer(
      startRepresentation(await ctx(), newId(), {
        employeeId: representation.id,
        substituteUserId: representation.colleague,
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      }),
    ),
  };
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
    const twoHotels = await readerOfTwoHotels(unitB, unitA);
    const oneHotel = await createUser();
    await assignRole(oneHotel, 'LA', unitB);
    clearGrantCache();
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
  });

  it('writing: the same reader changes nothing in A and what the director may in B, as the director of B alone', async () => {
    const twoHotels = await readerOfTwoHotels(unitB, unitA);
    const oneHotel = await createUser();
    await assignRole(oneHotel, 'LA', unitB);
    clearGrantCache();
    const twoOnA = await writes(twoHotels, 'A');
    expect(outcome(twoOnA)).toEqual(outcome(await writes(oneHotel, 'A')));
    for (const [what, value] of Object.entries(twoOnA)) expect(refusals, `${what}: ${value}`).toContain(value);
    // Control: in B both readers may do the same (the salary and bank details stay the Super Admin's).
    const twoOnB = await writes(twoHotels, 'B');
    expect(outcome(twoOnB)).toEqual(outcome(await writes(oneHotel, 'B')));
    // The exit is refused to both: the person's account also holds a role in A, beyond the director's area (F-01).
    expect(twoOnB).toMatchObject({ 'personnel document': 'ok', exit: 'PERMISSION_DENIED', representation: 'ok' });
  });
});
