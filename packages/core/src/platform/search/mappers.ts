// What search keeps of each kind of record (slice 2f, SE-2, SE-4, decision D-2): one mapper per record
// type, read in system scope by the job `search.index`. A mapper returns the row, or null when the record
// is not to be found (gone, or a file on no record). A protected value is never written (X-12): the
// mappers read only names, numbers, titles, descriptions, tags and document text.
import type { Tx } from '../../db/scope';
import { dueOf } from '../../modules/tasks/due';
import { berlinDate, dateOnly } from '../dates';
import type { RecordType } from '../registry/record-types';

export type SearchKind = 'task' | 'file' | 'employee' | 'account' | 'hotel' | 'time-correction';

export interface SearchRow {
  unitId: string | null;
  kind: SearchKind;
  module: string;
  processNumber: string | null;
  title: string;
  subtitle: string | null;
  body: string;
  statusKey: string | null;
  archivedAt: Date | null;
  occurredOn: Date | null;
  units: string[];
  ownUserIds: string[];
  viewRight: string | null;
}

/** Text of a document kept in the index; the rest is still in the file's text (decision D-4). */
const BODY_LIMIT = 200_000;
/** SE-11 (review 04, F-24): the day a record belongs to is the day in Berlin, as the search's period says. */
const day = (date: Date) => dateOnly(berlinDate(date));
const words = (...parts: (string | null | undefined)[]) => parts.filter((part): part is string => Boolean(part && part.trim())).join(' · ');

type Mapper = (tx: Tx, id: string) => Promise<SearchRow | null>;

async function taskRow(tx: Tx, id: string): Promise<SearchRow | null> {
  const task = await tx.task.findUnique({
    where: { id },
    select: {
      unitId: true,
      number: true,
      title: true,
      description: true,
      status: true,
      dueAt: true,
      allDay: true,
      createdAt: true,
      archivedAt: true,
      assigneeUserId: true,
      createdById: true,
      reviewerUserId: true,
      assignee: { select: { displayName: true } },
      unit: { select: { shortName: true } },
      checklist: { select: { items: { select: { label: true }, orderBy: { position: 'asc' } } } },
    },
  });
  if (!task) return null;
  const due = dueOf(task).dueOn;
  return {
    unitId: task.unitId,
    kind: 'task',
    module: 'tasks',
    processNumber: task.number,
    title: task.title,
    subtitle: words(task.assignee.displayName, task.unit.shortName),
    body: words(task.description, ...(task.checklist?.items.map((item) => item.label) ?? [])),
    statusKey: task.status,
    archivedAt: task.archivedAt,
    // The day it was closed, else the day it is due as the task shows it (a task without a time is due at the
    // end of its day, which is already the next day's first moment), else the day it was made.
    occurredOn: task.archivedAt ? day(task.archivedAt) : due ? dateOnly(due) : day(task.createdAt),
    units: [task.unitId],
    ownUserIds: [
      ...new Set([task.assigneeUserId, task.createdById, task.reviewerUserId].filter((value): value is string => Boolean(value))),
    ],
    viewRight: 'tasks.view',
  };
}

/** The records a file is on decide who finds it: today tasks (with their checklist items and comments) and hotels (logos). */
async function fileRow(tx: Tx, id: string): Promise<SearchRow | null> {
  const file = await tx.file.findUnique({
    where: { id },
    select: {
      unitId: true,
      title: true,
      tags: true,
      createdAt: true,
      currentVersionId: true,
      documentType: { select: { label: true } },
      links: { where: { unlinkedAt: null }, select: { entityType: true, entityId: true } },
    },
  });
  if (!file || file.links.length === 0) return null;
  // Review 05, F-34: a personnel document's file is not in search, neither its title nor its text; it is
  // found through the person's personnel file only.
  if (file.links.some((link) => link.entityType === 'PersonnelDocument')) return null;
  const taskIds = new Set<string>();
  let onUnit = false;
  for (const link of file.links) {
    if (link.entityType === 'Task') taskIds.add(link.entityId);
    else if (link.entityType === 'ChecklistItem') {
      const item = await tx.checklistItem.findUnique({ where: { id: link.entityId }, select: { run: { select: { taskId: true } } } });
      if (item) taskIds.add(item.run.taskId);
    } else if (link.entityType === 'Comment') {
      const comment = await tx.comment.findUnique({ where: { id: link.entityId }, select: { entityType: true, entityId: true } });
      if (comment?.entityType === 'Task') taskIds.add(comment.entityId);
    } else if (link.entityType === 'Unit') onUnit = true;
  }
  const tasks = taskIds.size
    ? await tx.task.findMany({
        where: { id: { in: [...taskIds] } },
        select: { assigneeUserId: true, createdById: true, reviewerUserId: true },
      })
    : [];
  const text = file.currentVersionId
    ? await tx.fileText.findUnique({ where: { fileVersionId: file.currentVersionId }, select: { content: true } })
    : null;
  return {
    unitId: file.unitId,
    kind: 'file',
    module: 'files',
    processNumber: null,
    title: file.title,
    subtitle: words(file.documentType?.label),
    body: words(file.tags.join(' '), text?.content.slice(0, BODY_LIMIT)),
    statusKey: null,
    archivedAt: null,
    occurredOn: day(file.createdAt),
    units: [file.unitId],
    ownUserIds: [
      ...new Set(
        tasks
          .flatMap((task) => [task.assigneeUserId, task.createdById, task.reviewerUserId])
          .filter((value): value is string => Boolean(value)),
      ),
    ],
    // A file on a task is found by who may see tasks; one only on a hotel (a logo) by who may see the hotel's settings.
    viewRight: taskIds.size > 0 ? 'tasks.view' : onUnit ? 'admin.settings_view' : null,
  };
}

async function employeeRow(tx: Tx, id: string): Promise<SearchRow | null> {
  const employee = await tx.employee.findUnique({
    where: { id },
    select: {
      firstName: true,
      lastName: true,
      employeeNumber: true,
      lifecycleStatus: true,
      updatedAt: true,
      entryDate: true,
      user: { select: { id: true } },
      assignments: {
        select: { unitId: true },
      },
    },
  });
  if (!employee) return null;
  return {
    unitId: null,
    kind: 'employee',
    module: 'hr',
    processNumber: employee.employeeNumber,
    title: `${employee.firstName} ${employee.lastName}`,
    // SE-11: no function and department here. They belong to one hotel's assignment, and a reader of another
    // hotel must neither see them nor find the person by them; the search adds them per reader (`employeeSubtitles`).
    subtitle: null,
    body: '',
    statusKey: employee.lifecycleStatus,
    archivedAt: employee.lifecycleStatus === 'DEACTIVATED' ? employee.updatedAt : null,
    occurredOn: employee.entryDate,
    units: [...new Set(employee.assignments.map((row) => row.unitId))],
    ownUserIds: employee.user ? [employee.user.id] : [],
    viewRight: 'hr.employee_view',
  };
}

async function accountRow(tx: Tx, id: string): Promise<SearchRow | null> {
  const user = await tx.user.findUnique({
    where: { id },
    select: {
      kind: true,
      displayName: true,
      email: true,
      status: true,
      updatedAt: true,
      createdAt: true,
      roleAssignments: { where: { endedAt: null }, select: { scopeUnitId: true } },
    },
  });
  if (!user || user.kind === 'SYSTEM') return null;
  return {
    unitId: null,
    kind: 'account',
    module: 'admin',
    processNumber: null,
    title: user.displayName,
    subtitle: user.email,
    body: '',
    statusKey: user.status,
    archivedAt: user.status === 'DEACTIVATED' ? user.updatedAt : null,
    occurredOn: day(user.createdAt),
    units: [...new Set(user.roleAssignments.map((row) => row.scopeUnitId).filter((value): value is string => Boolean(value)))],
    ownUserIds: [],
    viewRight: 'admin.users_view',
  };
}

async function hotelRow(tx: Tx, id: string): Promise<SearchRow | null> {
  const unit = await tx.unit.findUnique({
    where: { id },
    select: { name: true, shortName: true, code: true, archivedAt: true, createdAt: true },
  });
  if (!unit) return null;
  return {
    unitId: id,
    kind: 'hotel',
    module: 'admin',
    processNumber: unit.code,
    title: unit.name,
    subtitle: unit.shortName,
    body: '',
    statusKey: unit.archivedAt ? 'ARCHIVED' : 'ACTIVE',
    archivedAt: unit.archivedAt,
    occurredOn: day(unit.createdAt),
    units: [id],
    ownUserIds: [],
    viewRight: 'admin.settings_view',
  };
}

/**
 * Step 6 part 3 (slice 3b-2): a time correction, found by its number, the person and its reason by who may decide
 * it (`time.correction_decide`; a head's department is checked again when it opens). The values are not written.
 */
async function correctionRow(tx: Tx, id: string): Promise<SearchRow | null> {
  const c = await tx.correctionRequest.findUnique({
    where: { id },
    select: {
      unitId: true,
      number: true,
      workDate: true,
      reason: true,
      decisionReason: true,
      state: true,
      decidedAt: true,
      updatedAt: true,
      employee: { select: { firstName: true, lastName: true } },
      unit: { select: { shortName: true } },
    },
  });
  if (!c) return null;
  return {
    unitId: c.unitId,
    kind: 'time-correction',
    module: 'time',
    processNumber: c.number,
    title: `${c.employee.firstName} ${c.employee.lastName} · ${c.workDate.toISOString().slice(0, 10).split('-').reverse().join('.')}`,
    subtitle: c.unit.shortName,
    body: words(c.reason, c.decisionReason),
    statusKey: c.state,
    // A decided or withdrawn correction is done: it shows with the archive (SE-6).
    archivedAt: c.state === 'PENDING' ? null : (c.decidedAt ?? c.updatedAt),
    occurredOn: c.workDate,
    units: [c.unitId],
    ownUserIds: [],
    viewRight: 'time.correction_decide',
  };
}

/** The record types search knows, with their kind (SE-2). A later module adds its type here. */
export const SEARCH_MAPPERS: Partial<Record<RecordType, { kind: SearchKind; map: Mapper }>> = {
  Task: { kind: 'task', map: taskRow },
  File: { kind: 'file', map: fileRow },
  Employee: { kind: 'employee', map: employeeRow },
  User: { kind: 'account', map: accountRow },
  Unit: { kind: 'hotel', map: hotelRow },
  CorrectionRequest: { kind: 'time-correction', map: correctionRow },
};

export const SEARCH_KINDS: readonly SearchKind[] = ['task', 'file', 'employee', 'account', 'hotel', 'time-correction'];
export const typeOfKind = (kind: SearchKind): RecordType =>
  (Object.entries(SEARCH_MAPPERS).find(([, entry]) => entry?.kind === kind)?.[0] ?? 'Task') as RecordType;
export const isIndexed = (type: string): type is RecordType => Object.hasOwn(SEARCH_MAPPERS, type);
