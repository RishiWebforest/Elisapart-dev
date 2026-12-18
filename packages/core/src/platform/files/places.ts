// Where files can go (slice 2c, rule FL-2): one declaration in code per record type and purpose. A file
// has no rights of its own (X-11): the place answers who may see the record, who may add files and who
// manages them. A module that wants files on its records adds a place here.
import type { Tx } from '../../db/scope';
import { SYSTEM_ACTOR, SYSTEM_USER_ID, type Actor } from '../actor';
import { AppError } from '../errors';
import type { RecordType } from '../registry/record-types';
import type { AuthContext } from '../rights/engine/types';
import type { FileKindKey } from './catalogue';
import { writeAudit } from '../audit/audit.service';
import { authorize } from '../rights/engine/authorize';
import { actorOf } from '../rights/engine/context';
import { newId } from '../ids';

/**
 * Who makes a file come onto or leave a record: a person, or the system (a file removed because a virus
 * was found). The steps of a place run for both (rule X-20).
 */
export interface FileActor {
  userId: string;
  actor: Actor;
}
export const fileActorOf = (ctx: AuthContext, unitId?: string | null): FileActor => ({
  userId: ctx.principal.userId,
  actor: actorOf(ctx, unitId ?? undefined),
});
export const SYSTEM_FILE_ACTOR: FileActor = { userId: SYSTEM_USER_ID, actor: SYSTEM_ACTOR };

/** A record as the file service sees it. Loading it throws `NOT_FOUND` when the reader may not see it. */
export interface PlaceRecord {
  unitId: string;
  /** How the record is named in messages ("POT-TSK-2026-00042 · Linen stock check"). */
  label: string;
  /** The record's page, for "linked to" in the viewer; null when it has none. */
  href: string | null;
  /** Files may be added now (a closed task takes none). */
  open: boolean;
  /** The reader manages the record: may remove any file and change its facts. */
  manage: boolean;
  /**
   * K-7 (review 04, F-02): the record's files are what was handed in: none is removed now, by anybody (proof on
   * a task that waits for review or is closed; the photo a checklist item asked for). Sending the task back
   * or reopening it makes them removable again.
   */
  fixed?: boolean;
}

export interface FilePlace {
  recordType: RecordType;
  purpose: string;
  /** Several files, or exactly one (a logo). */
  many: boolean;
  /** At most this many files on one record (a comment: 5); without it, no limit. */
  maxFiles?: number;
  /** Only who manages the record may add files here (a logo); others get "not allowed". */
  addRequiresManage?: boolean;
  /** Kinds allowed here; without it the central setting `files.upload.allowedTypes`. */
  kinds?: readonly FileKindKey[];
  retentionCategory: string;
  module: string;
  /** The document type chosen in the upload dialog to start with: by the kind of the files (codes of the list). */
  defaultType: { image: string; other: string };
  load(tx: Tx, ctx: AuthContext, recordId: string): Promise<PlaceRecord>;
  /** After a file comes onto a record here, by an upload or by "use the existing file" (a logo becomes the hotel's logo). */
  onLinked?(tx: Tx, by: FileActor, recordId: string, fileId: string): Promise<void>;
  /** After a file leaves a record here, removed by a person or because a virus was found. */
  onUnlinked?(tx: Tx, by: FileActor, recordId: string, fileId: string): Promise<void>;
  /** After the usable content of a file here changed: its virus check finished, or a version was taken out. */
  onChanged?(tx: Tx, by: FileActor, recordId: string, fileId: string): Promise<void>;
}

/** LG-1: a hotel's logo for light or dark backgrounds; one file each, replaced by new versions. */
function logoPlace(purpose: 'logo' | 'logo-dark'): FilePlace {
  const column = purpose === 'logo' ? 'logoFileId' : 'logoDarkFileId';
  const setLogo = async (tx: Tx, by: FileActor, unitId: string, fileId: string | null) => {
    const changed = await tx.unitBranding.updateMany({
      where: { unitId },
      data: { [column]: fileId, version: { increment: 1 }, updatedById: by.userId },
    });
    if (changed.count === 0) {
      // A hotel made before its branding row existed: the row is made now, named like the hotel.
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { name: true } });
      await tx.unitBranding.create({
        data: {
          id: newId(),
          unitId,
          displayName: unit.name,
          [column]: fileId,
          createdById: by.userId,
          updatedById: by.userId,
        },
      });
    }
    await writeAudit(tx, by.actor, {
      unitId,
      module: 'admin',
      entityType: 'Unit',
      entityId: unitId,
      action: 'UPDATE',
      changes: [{ field: purpose === 'logo' ? 'logo' : 'logoDark', old: null, new: fileId }],
    });
  };
  return {
    recordType: 'Unit',
    purpose,
    many: false,
    addRequiresManage: true,
    kinds: ['png', 'jpeg', 'webp', 'svg'],
    retentionCategory: 'media',
    module: 'admin',
    defaultType: { image: 'logo', other: 'logo' },
    async load(tx, ctx, unitId) {
      // Seen by whoever may read the hotel's settings (SA-03); changed with `admin.units_manage` (SA only).
      await authorize(tx, ctx, 'admin.settings_view', { unitId, access: 'read' });
      const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { name: true } });
      if (!unit) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
      const manage = holdsGroup(ctx, 'admin.units_manage');
      return { unitId, label: unit.name, href: `/settings/hotels/${unitId}`, open: true, manage };
    },
    onLinked: (tx, by, unitId, fileId) => setLogo(tx, by, unitId, fileId),
    onUnlinked: (tx, by, unitId) => setLogo(tx, by, unitId, null),
  };
}

function holdsGroup(ctx: AuthContext, key: string): boolean {
  const info = ctx.grants.group.get(key);
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
}

/**
 * Slice 2h (PR-2, PR-3, decision D-4): the two documents of a service in the processor register: its data
 * processing agreement and its privacy information. One file each, replaced by new versions; PDF. The
 * register belongs to the group, a file to a unit: the files are Central's.
 */
function processorPlace(purpose: 'agreement' | 'privacy'): FilePlace {
  const refresh = async (tx: Tx, by: FileActor, processorId: string) => {
    const { refreshProcessorState } = await import('../processors/processors.service');
    await refreshProcessorState(tx, by, processorId);
  };
  return {
    recordType: 'Processor',
    purpose,
    many: false,
    addRequiresManage: true,
    kinds: ['pdf'],
    retentionCategory: 'general',
    module: 'admin',
    defaultType: { image: 'document', other: 'document' },
    async load(tx, ctx, processorId) {
      // The register is the Super Admin's (admin.processors_manage, group level): seen and kept by them alone.
      if (!holdsGroup(ctx, 'admin.processors_manage')) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
      const processor = await tx.processor.findUnique({ where: { id: processorId }, select: { name: true, state: true } });
      const central = await tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true }, orderBy: { createdAt: 'asc' } });
      if (!processor || !central) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
      return { unitId: central.id, label: processor.name, href: '/settings/processors', open: processor.state !== 'RETIRED', manage: true };
    },
    onLinked: (tx, by, processorId) => refresh(tx, by, processorId),
    onUnlinked: (tx, by, processorId) => refresh(tx, by, processorId),
    // PR-2: a document counts once its virus check is done; a version taken out changes it too.
    onChanged: (tx, by, processorId) => refresh(tx, by, processorId),
  };
}

const PLACES: readonly FilePlace[] = [
  {
    // D-1: photos and documents on a task, for everyone who may see it, while it is open.
    recordType: 'Task',
    purpose: 'attachment',
    many: true,
    retentionCategory: 'tasks',
    module: 'tasks',
    defaultType: { image: 'photo', other: 'document' },
    async load(tx, ctx, recordId) {
      // Imported here: tasks are a module, the file service a platform service (no cycle at load time).
      const { taskForFiles } = await import('../../modules/tasks/tasks.service');
      return { ...(await taskForFiles(tx, ctx, recordId)), href: `/tasks/${recordId}` };
    },
    // Review 05, F-27: the last proof of a handed-in task stays, also against a "done" at the same moment.
    async onUnlinked(tx, by, recordId) {
      const { guardProofRemoval } = await import('../../modules/tasks/tasks.service');
      await guardProofRemoval(tx, by.userId, recordId);
    },
  },
  {
    // Step 6 part 3 (EMP-06, 87:5802): a photo or document on a time correction (a note, a receipt), added by the person
    // or who decides it while the request waits; the deciders manage them. Kept as time records are.
    recordType: 'CorrectionRequest',
    purpose: 'attachment',
    many: true,
    maxFiles: 5,
    retentionCategory: 'time-records',
    module: 'time',
    defaultType: { image: 'photo', other: 'document' },
    async load(tx, ctx, recordId) {
      const { correctionForFiles } = await import('../../modules/time/queues.service');
      return correctionForFiles(tx, ctx, recordId);
    },
  },
  {
    // Slice 2e (CL-4): the photos of a checklist item, added by the task's responsible person while the
    // items may be answered; seen by whoever may see the task.
    recordType: 'ChecklistItem',
    purpose: 'photo',
    many: true,
    kinds: ['png', 'jpeg', 'webp'],
    retentionCategory: 'tasks',
    module: 'tasks',
    defaultType: { image: 'photo', other: 'photo' },
    async load(tx, ctx, recordId) {
      const { checklistItemForFiles } = await import('../../modules/tasks/checklist.service');
      return checklistItemForFiles(tx, ctx, recordId);
    },
    // Review 05, F-27: the photo of an answered item stays.
    async onUnlinked(tx, by, recordId) {
      const { guardPhotoRemoval } = await import('../../modules/tasks/checklist.service');
      await guardPhotoRemoval(tx, by.userId, recordId);
    },
  },
  logoPlace('logo'),
  logoPlace('logo-dark'),
  processorPlace('agreement'),
  processorPlace('privacy'),
  {
    // Build step 3, part 2 (PF-1 to PF-5): the one file of a personnel document, replaced by new versions.
    // Seen by the document's own rule: internal and disciplinary documents need their rights, the person
    // sees what is marked for them.
    recordType: 'PersonnelDocument',
    purpose: 'file',
    many: false,
    kinds: ['pdf', 'jpeg', 'png', 'docx'],
    retentionCategory: 'personnel-file',
    module: 'hr',
    defaultType: { image: 'personalunterlage-sonstige', other: 'personalunterlage-sonstige' },
    async load(tx, ctx, recordId) {
      const { personnelDocumentForFiles } = await import('../../modules/hr/personnel.service');
      return personnelDocumentForFiles(tx, ctx, recordId);
    },
    async onLinked(tx, by, recordId, fileId) {
      const { onPersonnelFileLinked } = await import('../../modules/hr/personnel.service');
      await onPersonnelFileLinked(tx, by, recordId, fileId);
    },
    async onUnlinked(tx, by, recordId, fileId) {
      const { onPersonnelFileUnlinked } = await import('../../modules/hr/personnel.service');
      await onPersonnelFileUnlinked(tx, by, recordId, fileId);
    },
  },
  {
    // Slice 2d (CM-6, D-5): up to five files on a comment, added by its author while it may be edited;
    // seen by whoever may see the comment: who may open its record and read its comments.
    recordType: 'Comment',
    purpose: 'attachment',
    many: true,
    maxFiles: 5,
    retentionCategory: 'comments',
    module: 'platform',
    defaultType: { image: 'photo', other: 'document' },
    async load(tx, ctx, recordId) {
      const comment = await tx.comment.findUnique({
        where: { id: recordId },
        select: { entityType: true, entityId: true, unitId: true, authorUserId: true, withdrawnAt: true, editableUntil: true },
      });
      // A withdrawn comment's files are hidden with it.
      if (!comment || comment.withdrawnAt) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
      const view = ctx.grants.units.get(comment.unitId)?.get('platform.comments_view_internal');
      if (!view || view.missing.length > 0 || view.scopes.length === 0) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
      if (comment.entityType !== 'Task') throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
      const { taskForFiles } = await import('../../modules/tasks/tasks.service');
      const task = await taskForFiles(tx, ctx, comment.entityId);
      return {
        unitId: comment.unitId,
        label: task.label,
        href: `/tasks/${comment.entityId}?comments=1`,
        open: comment.authorUserId === ctx.principal.userId && ctx.now.getTime() < comment.editableUntil.getTime(),
        manage: task.manage,
      };
    },
  },
];

/** Every place a file can sit, for what walks them all (the rule test of X-20, the retention scan). */
export const FILE_PLACES: readonly FilePlace[] = PLACES;

export function placeOf(recordType: string, purpose: string): FilePlace {
  const place = PLACES.find((entry) => entry.recordType === recordType && entry.purpose === purpose);
  // A place that is not declared is treated like a record that does not exist.
  if (!place) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return place;
}

export const hasPlace = (recordType: string, purpose: string): boolean =>
  PLACES.some((entry) => entry.recordType === recordType && entry.purpose === purpose);
