// Factories for integration tests in every package. Everything is created in system scope.
import { systemScope, withScope } from '../db/scope';
import { hashPassword } from '../modules/auth/crypto';
import { passkeyRegistrationOptionsFor, storePasskey } from '../modules/auth/passkey.service';
import { authTx } from '../modules/auth/session.service';
import { berlinDate, dateOnly, dayOf } from '../platform/dates';
import { pinDigest, randomPin } from '../modules/time/secrets';
import { newId } from '../platform/ids';
import { TIME_CLOCK_SETTINGS } from '../platform/settings/catalogue';
import { getSetting } from '../platform/settings/settings.service';
import { VirtualAuthenticator } from './virtual-authenticator';

type ExternalOrInternal = 'INTERNAL' | 'PAYROLL_OFFICE' | 'TAX_OFFICE' | 'OWNER_INVESTOR' | 'SUPPORT';
let counter = 0;

export const system = <T>(fn: Parameters<typeof withScope<T>>[1]) => withScope(systemScope('test'), fn);

export async function createUnit(code: string, type: 'HOTEL' | 'CENTRAL' = 'HOTEL'): Promise<string> {
  const id = newId();
  await system((tx) => tx.unit.create({ data: { id, type, code, name: `Test ${code}`, shortName: code } }));
  return id;
}

export async function createUser(overrides: { kind?: ExternalOrInternal; email?: string } = {}): Promise<string> {
  const id = newId();
  counter += 1;
  await system((tx) =>
    tx.user.create({
      data: {
        id,
        kind: overrides.kind ?? 'INTERNAL',
        email: overrides.email ?? `user-${id}@example.test`,
        firstName: 'Test',
        lastName: `User ${counter}`,
        displayName: `Test User ${counter}`,
        status: 'ACTIVE',
      },
    }),
  );
  return id;
}

/**
 * A bare employee record, for tests that need "this account is an employee": users.employee_id is a
 * foreign key since the employees migration. It belongs to no hotel, so no list shows it.
 */
export async function createEmployeeRecord(): Promise<string> {
  const id = newId();
  await system((tx) =>
    tx.employee.create({
      data: {
        id,
        employeeNumber: `T-${id}`,
        firstName: 'Test',
        lastName: 'Employee',
        email: `employee-${id}@example.test`,
        phone: '0',
        entryDate: new Date('2025-01-01T00:00:00.000Z'),
      },
    }),
  );
  return id;
}

/** An active account with a password, for sign-in tests. */
export async function createUserWithPassword(
  password: string,
  overrides: { kind?: ExternalOrInternal; passkeyRequired?: boolean } = {},
): Promise<{ id: string; email: string }> {
  const id = await createUser({ kind: overrides.kind });
  const hash = await hashPassword(password);
  const user = await system(async (tx) => {
    await tx.passwordCredential.create({ data: { userId: id, hash } });
    return tx.user.update({ where: { id }, data: { passkeyRequired: overrides.passkeyRequired ?? false } });
  });
  return { id, email: user.email };
}

/** Gives a user a standard or seeded role in one unit (or group-wide for SA with `unitId` omitted). */
/**
 * A role for a test account, from now (the database's clock), or from `options.validFrom` for a test that sets
 * the clock to a fixed day (review 09 fixes, part 5: a role given at the real time does not exist on a fixed day
 * once the real clock has passed it).
 */
export async function assignRole(userId: string, roleKey: string, unitId?: string, options: { validFrom?: Date } = {}): Promise<void> {
  await system(async (tx) => {
    const role = await tx.role.findUniqueOrThrow({ where: { key: roleKey } });
    await tx.roleAssignment.create({
      data: {
        id: newId(),
        userId,
        roleId: role.id,
        scopeType: unitId ? 'UNIT' : 'GROUP_WIDE',
        scopeUnitId: unitId ?? null,
        reason: unitId ? null : 'test',
        assignedById: userId,
        ...(options.validFrom ? { validFrom: options.validFrom } : {}),
      },
    });
  });
}

/**
 * AGENT.md §6, review 06 F-26: "another unit's data" is tested with a reader of two hotels: the hotel
 * director of `directs` who is also an employee of `worksIn`. A reader of one hotel proves the database
 * scope, not the rule. Returns the account's id.
 */
export async function readerOfTwoHotels(directs: string, worksIn: string): Promise<string> {
  const userId = await createUser();
  await assignRole(userId, 'LA', directs);
  await assignRole(userId, 'EMP', worksIn);
  return userId;
}

/** Registers a software passkey for a user, through the real registration code. */
export async function createPasskey(userId: string, name = 'Test passkey'): Promise<VirtualAuthenticator> {
  const authenticator = new VirtualAuthenticator();
  const now = new Date();
  const result = await authTx(async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, displayName: true } });
    const { challengeId, options } = await passkeyRegistrationOptionsFor(tx, user, {}, now);
    return storePasskey(tx, userId, { challengeId, response: authenticator.create(options), name }, undefined, now);
  });
  if ('error' in result) throw result.error;
  return authenticator;
}

/**
 * The calendar day (YYYY-MM-DD, Berlin) a number of days from today, or from `from`. Counted on the
 * calendar: adding 24 hours to "now" lands a day too far late on the evening before the clocks go
 * forward. Tests take their dates from here and never write one out that the clock will pass.
 */
export function dayFromToday(offset: number, from: Date = new Date()): string {
  const day = dateOnly(berlinDate(from));
  day.setUTCDate(day.getUTCDate() + offset);
  return dayOf(day);
}

/**
 * The id of the central value of the list `employee-function` with this name (rule E-10), made when it
 * does not exist yet. Tests that create employees name their functions through it.
 */
export async function functionValue(label: string): Promise<string> {
  return system(async (tx) => {
    const existing = await tx.masterValue.findFirst({ where: { listKey: 'employee-function', unitId: null, label }, select: { id: true } });
    if (existing) return existing.id;
    const id = newId();
    await tx.masterValue.create({
      data: { id, listKey: 'employee-function', unitId: null, code: `t-${id.slice(-12)}`, label, isLocal: false },
    });
    return id;
  });
}

/** Several of them at once: `{ Rezeption: '<id>', … }`. */
export async function functionValues(labels: readonly string[]): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const label of labels) result[label] = await functionValue(label);
  return result;
}

/** Switches modules live (stage PRODUCTION) in a hotel, as an approved go-live would; `by` is who approved it. */
export async function moduleLive(unitId: string, modules: readonly string[], by: string): Promise<void> {
  await system(async (tx) => {
    for (const module of modules) {
      const existing = await tx.unitModule.findFirst({ where: { unitId, module: module as never }, select: { id: true } });
      if (existing) continue;
      const goLive = await tx.goLiveRecord.create({
        data: {
          id: newId(),
          unitId,
          module: module as never,
          approvedById: by,
          effectiveDate: new Date('2026-01-01'),
          releaseVersion: 'test',
        },
      });
      await tx.unitModule.create({
        data: { id: newId(), unitId, module: module as never, stage: 'PRODUCTION', currentGoLiveId: goLive.id },
      });
    }
  });
}

/**
 * A PIN of the configured length that no active PIN has (review 10 F-24): a fixed "wrong" PIN can be someone's live
 * PIN in the shared test database, and then it answers as a right one.
 */
export async function unusedPin(): Promise<string> {
  const length = await system((tx) => getSetting(tx, TIME_CLOCK_SETTINGS.pinLength, { at: new Date() }));
  for (let draw = 0; draw < 200; draw += 1) {
    const pin = randomPin(length);
    const taken = await system((tx) => tx.kioskPin.count({ where: { pinDigest: pinDigest(pin), revokedAt: null } }));
    if (taken === 0) return pin;
  }
  throw new Error('setup: no unused PIN found');
}
