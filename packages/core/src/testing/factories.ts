// Factories for integration tests in every package. Everything is created in system scope.
import { systemScope, withScope } from '../db/scope';
import { hashPassword } from '../modules/auth/crypto';
import { newId } from '../platform/ids';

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
export async function assignRole(userId: string, roleKey: string, unitId?: string): Promise<void> {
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
      },
    });
  });
}
