// Hotel isolation, lock 2 of 2 (architecture §3): every database access runs inside a transaction
// that tells PostgreSQL which units the actor may see. Row-level security does the rest.
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';
import { db } from './client';

export type Tx = Prisma.TransactionClient;

export type Scope =
  /**
   * A signed-in actor: the units their rights cover (resolved once per request by the rights engine).
   * groupLevel = the actor holds a GROUP_WIDE grant and may read and write central rows (unit_id null).
   */
  | {
      kind: 'units';
      unitIds: readonly string[];
      groupLevel?: boolean;
      /** The person the request acts as: their own rows (messages, push devices) are visible (slice 2b). */
      userId?: string;
    }
  /** Jobs, migrations, health checks: sees every unit. Name the reason; it goes to logs and audit. */
  | { kind: 'system'; reason: string };

const unitIdsSchema = z.array(z.uuid());

export interface ScopeOptions {
  /** Milliseconds; Prisma's default (5 s) is too short for imports and month closes. */
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
}

export async function withScope<T>(scope: Scope, fn: (tx: Tx) => Promise<T>, options: ScopeOptions = {}): Promise<T> {
  const unitIds = scope.kind === 'units' ? unitIdsSchema.parse(scope.unitIds) : [];
  const unitIdsLiteral = `{${unitIds.join(',')}}`;
  const groupLevel = scope.kind === 'units' && scope.groupLevel === true ? 'true' : 'false';
  const userId = scope.kind === 'units' && scope.userId ? z.uuid().parse(scope.userId) : '';
  return db().$transaction(
    async (tx) => {
      // `true` = transaction-local: the pooled connection forgets the scope at commit or rollback.
      await tx.$executeRaw`SELECT set_config('app.scope', ${scope.kind}, true), set_config('app.unit_ids', ${unitIdsLiteral}, true), set_config('app.group_level', ${groupLevel}, true), set_config('app.user_id', ${userId}, true)`;
      return fn(tx);
    },
    { timeout: options.timeout ?? 15_000, isolationLevel: options.isolationLevel },
  );
}

export function systemScope(reason: string): Scope {
  return { kind: 'system', reason };
}

type Results<T extends readonly (() => unknown)[]> = { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };

/**
 * Several reads in one transaction, one after another (AGENT.md §4). A transaction has one connection:
 * reads started together with Promise.all only queue there, and pg refuses that pattern from pg 9 on
 * (today a deprecation warning). Each step is a function, so it starts only when the one before has ended.
 */
export async function inOrder<const T extends readonly (() => unknown)[]>(steps: T): Promise<Results<T>> {
  const results: unknown[] = [];
  for (const step of steps) results.push(await step());
  return results as Results<T>;
}
