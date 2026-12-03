// The deterministic hold for same-moment tests (review 08 decision 10; `AGENT.md` §4 and §6): a second connection
// holds the first row, the call is seen waiting on a lock, then the holder takes the second row. Plain
// `Promise.all` may let the two run one after the other and prove nothing. Taken from the probes of review 08
// (P-LX, P-PW, P-MR). Tests only: it connects as the owner.
import pg from 'pg';
import { systemScope, withScope } from '../db/scope';
import { isAppError } from '../platform/errors';
import { assertTestDatabase } from './index';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const withLimit = <T>(promise: Promise<T>, ms: number, fallback: T) =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

/** One line for an answer: `ok`, the app error's code and details, or the database error it was. */
export function answerOf(error: unknown): string {
  if (isAppError(error)) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  const text = (e.message ?? String(error)).replace(/\s+/g, ' ');
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : `${text.slice(0, 120)}${text.length > 120 ? ` … ${text.slice(-160)}` : ''}`}`;
}

/** A database error: anything that is not an app error, or a deadlock or serialisation failure. */
export const isDatabaseError = (line: string) =>
  line.startsWith('non-app-error') || line.startsWith('db-error') || /40P01|40001|P2034|deadlock/i.test(line);

async function plainOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: assertTestDatabase(process.env.DATABASE_OWNER_URL, 'DATABASE_OWNER_URL') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

// Asked as the app role: pg_stat_activity shows another role's wait only to a superuser, and every session of the
// app runs as the app role.
const waitingOnLocks = async () =>
  (
    await withScope(
      systemScope('testing: who waits on a lock'),
      (tx) =>
        tx.$queryRaw<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
  )[0]?.n ?? 0;

const dbError = (e: { code?: string; message?: string }) => `db-error ${e.code} ${e.message?.replace(/\s+/g, ' ').slice(0, 120)}`;

export interface HoldResult {
  /** Whether PostgreSQL showed the call waiting on a lock before the holder's second step. */
  waited: boolean;
  first: string;
  call: string;
  second: string;
}

/**
 * The holder (owner, system scope, statement limit 20 s) runs `first`; the call starts; once PostgreSQL shows it
 * waiting on a lock (at most 5 s), the holder runs `second` (or nothing: the control), then commits (rolls back
 * after an error). The call's answer is awaited after that, at most 30 s.
 */
export async function holdThen(
  first: [string, unknown[]],
  call: () => Promise<unknown>,
  second: [string, unknown[]] | null,
): Promise<HoldResult> {
  return plainOwner(async (holder) => {
    let waited = false;
    let firstAnswer = 'not run';
    let secondAnswer = second ? 'not run' : 'none (commit)';
    let callAnswer = 'not started';
    try {
      await holder.query('BEGIN');
      await holder.query(`SET LOCAL statement_timeout = '20s'`);
      await holder.query(`SELECT set_config('app.scope', 'system', true)`);
      firstAnswer = await holder.query(first[0], first[1]).then((r) => `ok rows=${r.rowCount}`, dbError);
      let settled = false;
      const pending = call()
        .then(
          () => 'ok',
          (error: unknown) => answerOf(error),
        )
        .finally(() => {
          settled = true;
        });
      for (let tries = 0; tries < 500 && !waited && !settled; tries += 1) {
        if ((await waitingOnLocks()) >= 1) waited = true;
        else await pause(10);
      }
      if (second) secondAnswer = await holder.query(second[0], second[1]).then((r) => `ok rows=${r.rowCount}`, dbError);
      await holder.query(secondAnswer.startsWith('db-error') ? 'ROLLBACK' : 'COMMIT').catch(() => undefined);
      callAnswer = await withLimit(pending, 30_000, 'no answer within 30 s');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
    }
    return { waited, first: firstAnswer, call: callAnswer, second: secondAnswer };
  });
}

export const holdLine = (h: HoldResult) =>
  `holder first=${h.first} | call waited on a lock=${h.waited} | holder second=${h.second} | call=${h.call}`;
