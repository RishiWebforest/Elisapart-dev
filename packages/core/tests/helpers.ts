// Factories for integration tests; shared with the other packages through '@elisapart/core/testing'.
import type { EntryView } from '../src/platform/audit/entries';
import { recordHistoryPage } from '../src/platform/audit/history';
import type { AuthContext } from '../src/platform/rights/engine/types';
import { system as systemScoped } from '../src/testing/factories';
export {
  assignRole,
  createEmployeeRecord,
  createPasskey,
  createUnit,
  createUser,
  createUserWithPassword,
  dayFromToday,
  functionValue,
  functionValues,
  moduleLive,
  readerOfTwoHotels,
  system,
} from '../src/testing/factories';
export { VirtualAuthenticator } from '../src/testing/virtual-authenticator';

/** A record's history as its History panel shows it to this reader (slice 2d): the newest 30 entries. */
export async function historyOf(ctx: AuthContext, type: string, id: string): Promise<EntryView[]> {
  return (await recordHistoryPage(ctx, type, id)).entries;
}

/**
 * Runs the calls so that they meet at the same moment, for real (AGENT.md §6: a same-moment test must make
 * the calls overlap, not hope for it). `hold` takes a lock every call needs; each call is started and the
 * test waits until PostgreSQL reports it waiting for that lock; then the lock is let go and all continue
 * together. A call that ends without waiting (it was refused early) counts as arrived. Answers come back
 * in the order of the calls; a call that throws rejects the whole.
 */
export async function atTheSameMoment<T>(
  hold: (tx: Parameters<Parameters<typeof systemScoped>[0]>[0]) => Promise<unknown>,
  calls: (() => Promise<T>)[],
): Promise<T[]> {
  const waiting = async () =>
    (
      await systemScoped(
        (tx) =>
          tx.$queryRaw<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      )
    )[0]?.n ?? 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const holder = systemScoped(async (tx) => {
    await hold(tx);
    locked();
    await gate;
  });
  await isLocked;
  const started: Promise<T>[] = [];
  try {
    for (const [index, call] of calls.entries()) {
      let settled = false;
      const run = call().finally(() => {
        settled = true;
      });
      // Not unhandled while the others are started; the caller gets the rejection from Promise.all below.
      run.catch(() => undefined);
      started.push(run);
      for (let tries = 0; tries < 400 && !settled && (await waiting()) < index + 1; tries += 1) await new Promise((r) => setTimeout(r, 10));
      if (!settled && (await waiting()) < index + 1) throw new Error(`call ${index + 1} did not reach the lock`);
    }
  } finally {
    release();
    await holder;
  }
  return Promise.all(started);
}
