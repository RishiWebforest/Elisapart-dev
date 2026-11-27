// Rule NT-1 (slice 2b): telling people something is one call, made in the transaction of the change
// it belongs to. It only queues the work: the worker resolves who gets it, checks each may see the
// record and writes the Info Board rows (fanout.service.ts). A change that rolls back tells nobody (X-14).
import type { Tx } from '../../db/scope';
import { currentContext } from '../context';
import { enqueue, QUEUES } from '../jobs';
import { assertRecordType, type RecordType } from '../registry/record-types';
import { eventType } from './events';

/** Who gets it. The worker resolves rules at the time it runs. */
export type Recipients =
  /** These accounts. */
  | { users: readonly string[] }
  /** Everyone who holds this right in this hotel (e.g. the hotel's master data admins). */
  | { holders: { right: string; unitId: string } }
  /** Everyone who holds this group-level right (a central decision, My Approvals: slice 2e). */
  | { groupHolders: { right: string } }
  /** The admins who manage this account's sessions and may see it (suspicious sign-ins). */
  | { accountAdmins: string };

export interface NotifyInput {
  event: string;
  recordType: RecordType;
  recordId: string;
  /** The hotel of the record; none for group-level events. */
  unitId: string | null;
  recipients: Recipients;
  /** Values for the text. Only what the text needs, never a value a recipient may not see (X-12). */
  params?: Record<string, string | number | null>;
  /** Who caused it; they are not told about their own action (NT-2). Null = the system. */
  actorUserId: string | null;
  /** The same key twice tells each person once. Defaults to event, record and request. */
  dedupeKey?: string;
  /** A reminder that caused it (slice 2b-3). */
  reminderId?: string;
}

export interface FanoutJob extends Omit<NotifyInput, 'params'> {
  params: Record<string, string | number | null>;
  dedupeKey: string;
  at: string;
}

export async function notify(tx: Tx, input: NotifyInput): Promise<void> {
  if (!eventType(input.event))
    throw new Error(`notification event "${input.event}" is not in the catalogue (platform/notifications/events.ts)`);
  assertRecordType(input.recordType);
  const job: FanoutJob = {
    ...input,
    params: input.params ?? {},
    dedupeKey: input.dedupeKey ?? `${input.event}:${input.recordId}:${currentContext()?.requestId ?? new Date().toISOString()}`,
    at: new Date().toISOString(),
  };
  await enqueue(tx, QUEUES.notificationsFanout, job);
}
