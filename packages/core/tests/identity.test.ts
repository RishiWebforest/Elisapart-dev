// Database rules of the identity migration (area 01): what must hold whoever writes the row.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { disconnectDb, newId } from '../src';
import { db } from '../src/db/client';
import { ownerPool } from '../src/testing';
import { createEmployeeRecord, createUser, system } from './helpers';

const owner = ownerPool();
afterAll(async () => {
  await owner.end();
  await disconnectDb();
});

const hash = () => createHash('sha256').update(randomBytes(32)).digest();

async function createSession(userId: string) {
  const deviceId = newId();
  const sessionId = newId();
  await system(async (tx) => {
    await tx.device.create({ data: { id: deviceId, userId, deviceKeyHash: hash(), label: 'Safari on iPhone' } });
    await tx.session.create({
      data: {
        id: sessionId,
        userId,
        deviceId,
        tokenHash: hash(),
        authMethod: 'PASSKEY',
        absoluteExpiresAt: new Date(Date.now() + 86_400_000),
      },
    });
  });
  return { deviceId, sessionId };
}

describe('users', () => {
  it('there is exactly one SYSTEM user, seeded by the migration', async () => {
    const systemUsers = await system((tx) => tx.user.findMany({ where: { kind: 'SYSTEM' } }));
    expect(systemUsers.map((u) => u.email)).toEqual(['system@elisapart.invalid']);
    await expect(
      system((tx) =>
        tx.user.create({
          data: { id: newId(), kind: 'SYSTEM', email: 'second@example.test', firstName: 'x', lastName: 'x', displayName: 'x' },
        }),
      ),
    ).rejects.toThrow();
  });

  it('the e-mail is unique whatever its letter case', async () => {
    await createUser({ email: 'Marlene.Vogt@example.test' });
    await expect(createUser({ email: 'marlene.vogt@EXAMPLE.test' })).rejects.toThrow();
  });

  it('only an internal account can be linked to an employee', async () => {
    // A real employee, so the refusal is the rule about the kind of account and not a missing record.
    const employeeId = await createEmployeeRecord();
    await expect(
      system((tx) =>
        tx.user.create({
          data: {
            id: newId(),
            kind: 'PAYROLL_OFFICE',
            employeeId,
            email: `po-${newId()}@example.test`,
            firstName: 'x',
            lastName: 'x',
            displayName: 'x',
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it('a deactivated account always has its deactivation time, and an active one never', async () => {
    const id = await createUser();
    await expect(system((tx) => tx.user.update({ where: { id }, data: { status: 'DEACTIVATED' } }))).rejects.toThrow();
    await expect(system((tx) => tx.user.update({ where: { id }, data: { deactivatedAt: new Date() } }))).rejects.toThrow();
    await system((tx) =>
      tx.user.update({ where: { id }, data: { status: 'DEACTIVATED', deactivatedAt: new Date(), deactivationReason: 'OTHER' } }),
    );
  });
});

describe('sessions', () => {
  it('an ended session has both its end time and its reason', async () => {
    const { sessionId } = await createSession(await createUser());
    await expect(system((tx) => tx.session.update({ where: { id: sessionId }, data: { endedAt: new Date() } }))).rejects.toThrow();
    await system((tx) => tx.session.update({ where: { id: sessionId }, data: { endedAt: new Date(), endReason: 'LOGOUT' } }));
  });

  it('a device key is unique per user', async () => {
    const userId = await createUser();
    const key = hash();
    await system((tx) => tx.device.create({ data: { id: newId(), userId, deviceKeyHash: key, label: 'a' } }));
    await expect(system((tx) => tx.device.create({ data: { id: newId(), userId, deviceKeyHash: key, label: 'b' } }))).rejects.toThrow();
  });
});

describe('security events (audit.security_events)', () => {
  it('an event lands in its month partition, not in the default one', async () => {
    const id = newId();
    await system((tx) =>
      tx.securityEvent.create({ data: { id, type: 'LOGIN_FAILED', emailAttempted: 'nobody@example.test', ip: '203.0.113.7' } }),
    );
    const where = await owner.query(`SELECT tableoid::regclass::text AS part FROM audit.security_events WHERE id = $1`, [id]);
    expect(where.rows[0].part).toMatch(/^audit_parts\.security_events_\d{4}_\d{2}$/);
  });

  it('is append-only for the app role', async () => {
    await expect(system((tx) => tx.securityEvent.updateMany({ data: { suspicious: true } }))).rejects.toThrow(/permission denied/);
    await expect(system((tx) => tx.securityEvent.deleteMany({}))).rejects.toThrow(/permission denied/);
  });

  it('the app role cannot read a partition directly', async () => {
    await expect(db().$queryRawUnsafe('SELECT 1 FROM audit_parts.security_events_default LIMIT 1')).rejects.toThrow(/permission denied/);
  });

  it('the app role can ask for future partitions but cannot name another table', async () => {
    const created = await db().$queryRaw<{ n: number }[]>`SELECT audit.ensure_partitions('security_events', 12) AS n`;
    expect(created[0]?.n).toBe(0);
    await expect(db().$queryRaw`SELECT audit.ensure_partitions('users', 1)`).rejects.toThrow(/unknown audit table/);
  });
});
