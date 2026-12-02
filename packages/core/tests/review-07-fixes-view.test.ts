// Review 07 fixes, part 4 (docs/plans/review-07-fixes.md): F-20, a view started with a hotel. Building the
// viewed person's rights can fail in two ways: the person cannot be built (an AppError: not active, say),
// which means "not a hotel of this person", or something else fails (the database), which must not be
// turned into that answer. The second is made here by replacing the builder for one marked account.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError, disconnectDb, signInWithPassword, startViewAs } from '../src';
import { contextForSession } from '../src/modules/auth/view-as.service';
import { authenticateSession } from '../src/modules/auth/session.service';
import { stopSenderBoss } from '../src/platform/jobs';
import type * as ContextModule from '../src/platform/rights/engine/context';
import { assignRole, createUnit, createUser, createUserWithPassword } from './helpers';

const failing = vi.hoisted(() => ({ userId: '' }));
vi.mock('../src/platform/rights/engine/context', async (importOriginal) => {
  const original = await importOriginal<typeof ContextModule>();
  return {
    ...original,
    buildAuthContext: (userId: string, options?: Parameters<typeof original.buildAuthContext>[1]) =>
      userId === failing.userId
        ? Promise.reject(new Error('connection lost (made by the test)'))
        : original.buildAuthContext(userId, options),
  };
});

const PASSWORD = 'correct horse battery';
const client = { ip: '127.0.0.1', userAgent: 'vitest' };
let unitA: string;

beforeAll(async () => {
  unitA = await createUnit('RXV');
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 07 fixes, part 4: a view started with a hotel (F-20)', () => {
  it('a failure to build the viewed person\'s rights is not "not a hotel of this person"', async () => {
    const admin = await createUserWithPassword(PASSWORD);
    await assignRole(admin.id, 'SA');
    const signedIn = await signInWithPassword({ email: admin.email, password: PASSWORD, client });
    const state = await authenticateSession(signedIn.sessionToken);
    const own = await contextForSession(state);
    const employee = await createUser();
    await assignRole(employee, 'EMP', unitA);
    failing.userId = employee;
    const answer = await startViewAs(own, state, { targetUserId: employee, reason: 'Frage', unitId: unitA }).then(
      () => 'ok',
      (error: unknown) => (error instanceof AppError ? `${error.code}:${error.details?.[0]?.code ?? ''}` : 'not an AppError'),
    );
    expect(answer).toBe('not an AppError');
  });
});
