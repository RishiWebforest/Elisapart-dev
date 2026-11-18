// Rebuilds the test database (as the core tests do) and creates the people the flows use.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

export const FIXTURES = resolve(import.meta.dirname, '.fixtures.json');
export const PASSWORD = 'e2e password long enough';

export default async function setup(): Promise<void> {
  config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });
  const { default: rebuild } = await import('../../../packages/core/tests/global-setup');
  await rebuild();
  const core = await import('@elisapart/core');
  const testing = await import('@elisapart/core/testing');

  const hotel = await testing.createUnit('POT');
  const admin = await testing.createUserWithPassword(PASSWORD);
  await testing.assignRole(admin.id, 'SA');
  const employee = await testing.createUserWithPassword(PASSWORD);
  await testing.assignRole(employee.id, 'EMP', hotel);
  const invited = await core.bootstrap({ admin: { email: 'invited@example.test', firstName: 'Ina', lastName: 'Neu' } });

  writeFileSync(FIXTURES, JSON.stringify({ hotel, admin, employee, invitationLink: invited.admin?.invitationLink }));
  await core.disconnectDb();
}
