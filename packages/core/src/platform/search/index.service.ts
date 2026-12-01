// Keeping the search rows in step with the records (slice 2f, SE-8, rule X-14). A change queues
// `search.index` in its own transaction (through the audit entry every change writes, `writeAudit`):
// a rolled-back change queues nothing. The job reads the record in system scope through its mapper and
// writes or removes the row. `reindexSearch` rebuilds a kind, or all, in batches (job `search.reindex`,
// command `pnpm search:reindex`); rows are replaced in place, so search stays usable meanwhile.
import { systemScope, withScope, type Tx } from '../../db/scope';
import { newId } from '../ids';
import { enqueue, QUEUES } from '../jobs';
import type { RecordType } from '../registry/record-types';
import { isIndexed, SEARCH_KINDS, SEARCH_MAPPERS, typeOfKind, type SearchKind } from './mappers';

export interface IndexJob {
  type: RecordType;
  id: string;
}

/** Queues the search row of a record to be built again, in the caller's transaction. Other types: nothing. */
export async function queueSearchIndex(tx: Tx, type: string, id: string): Promise<void> {
  if (!isIndexed(type)) return;
  await enqueue(tx, QUEUES.searchIndex, { type, id } satisfies IndexJob);
}

/** Writes or removes one row, in the given transaction (system scope). */
async function writeRow(tx: Tx, type: RecordType, id: string): Promise<'written' | 'removed'> {
  const mapper = SEARCH_MAPPERS[type];
  const row = mapper ? await mapper.map(tx, id) : null;
  if (!row) {
    await tx.searchDocument.deleteMany({ where: { entityType: type, entityId: id } });
    return 'removed';
  }
  const data = { ...row, indexedAt: new Date() };
  await tx.searchDocument.upsert({
    where: { entityType_entityId: { entityType: type, entityId: id } },
    create: { id: newId(), entityType: type, entityId: id, ...data },
    update: data,
  });
  return 'written';
}

/** The job `search.index`. A task's files follow it (who may find them depends on the task's people). */
export async function indexRecord(job: IndexJob): Promise<{ result: string }> {
  return withScope(systemScope('search: index'), async (tx) => {
    const result = await writeRow(tx, job.type, job.id);
    if (job.type === 'Task') {
      // SE-11 (review 04, F-24): also the files on the task's comments and checklist items. Who may find a
      // file depends on the people of its task, wherever on the task it hangs.
      const comments = await tx.comment.findMany({ where: { entityType: 'Task', entityId: job.id }, select: { id: true } });
      const items = await tx.checklistItem.findMany({ where: { run: { taskId: job.id } }, select: { id: true } });
      const files = await tx.fileLink.findMany({
        where: {
          unlinkedAt: null,
          OR: [
            { entityType: 'Task', entityId: job.id },
            { entityType: 'Comment', entityId: { in: comments.map((comment) => comment.id) } },
            { entityType: 'ChecklistItem', entityId: { in: items.map((item) => item.id) } },
          ],
        },
        select: { fileId: true },
      });
      for (const fileId of new Set(files.map((file) => file.fileId))) await writeRow(tx, 'File', fileId);
    }
    return { result };
  });
}

const BATCH = 200;

async function idsOf(tx: Tx, type: RecordType, after: string | null): Promise<string[]> {
  const where = after ? { id: { gt: after } } : {};
  const args = { where, select: { id: true }, orderBy: { id: 'asc' as const }, take: BATCH };
  switch (type) {
    case 'Task':
      return (await tx.task.findMany(args)).map((row) => row.id);
    case 'File':
      return (await tx.file.findMany(args)).map((row) => row.id);
    case 'Employee':
      return (await tx.employee.findMany(args)).map((row) => row.id);
    case 'User':
      return (await tx.user.findMany(args)).map((row) => row.id);
    case 'Unit':
      return (await tx.unit.findMany(args)).map((row) => row.id);
    default:
      return [];
  }
}

/** The job `search.reindex`: every record of a kind (or of all kinds) again, and rows whose record is gone removed. */
export async function reindexSearch(job: { kind?: SearchKind | null } = {}): Promise<Record<string, number>> {
  const kinds = job.kind ? [job.kind] : SEARCH_KINDS;
  const counts: Record<string, number> = {};
  for (const kind of kinds) {
    const type = typeOfKind(kind);
    let after: string | null = null;
    let written = 0;
    for (;;) {
      const ids: string[] = await withScope(systemScope('search: reindex'), (tx) => idsOf(tx, type, after));
      if (ids.length === 0) break;
      await withScope(systemScope('search: reindex'), async (tx) => {
        for (const id of ids) if ((await writeRow(tx, type, id)) === 'written') written += 1;
      });
      after = ids[ids.length - 1] ?? null;
    }
    // Rows of records that no longer exist.
    await withScope(systemScope('search: reindex'), async (tx) => {
      const rows = await tx.searchDocument.findMany({ where: { entityType: type }, select: { entityId: true } });
      for (const row of rows) if (!(await SEARCH_MAPPERS[type]?.map(tx, row.entityId))) await writeRow(tx, type, row.entityId);
    });
    counts[kind] = written;
  }
  return counts;
}
