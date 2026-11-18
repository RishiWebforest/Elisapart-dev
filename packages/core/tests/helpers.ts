// Factories for integration tests. Everything is created in system scope.
import { newId, systemScope, withScope } from '../src';

let counter = 0;

export async function createUnit(code: string, type: 'HOTEL' | 'CENTRAL' = 'HOTEL'): Promise<string> {
  const id = newId();
  await withScope(systemScope('test'), (tx) => tx.unit.create({ data: { id, type, code, name: `Test ${code}`, shortName: code } }));
  return id;
}

export async function createUser(
  overrides: { kind?: 'INTERNAL' | 'PAYROLL_OFFICE' | 'TAX_OFFICE' | 'OWNER_INVESTOR' | 'SUPPORT'; email?: string } = {},
): Promise<string> {
  const id = newId();
  counter += 1;
  await withScope(systemScope('test'), (tx) =>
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

export const system = <T>(fn: Parameters<typeof withScope<T>>[1]) => withScope(systemScope('test'), fn);
