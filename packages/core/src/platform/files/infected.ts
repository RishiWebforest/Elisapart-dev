// A stored file in which the scanner found a virus (UP-5, FL-13). The content is marked and removed from
// storage. Only the version with the virus goes: a file that has an earlier usable version returns to it
// and stays on its records; a file without one leaves every record it is on, by the same way out as a
// removal by a person (rule X-20: the place's own step, open confirmation requests and reminders closed,
// the record's history). The person who uploaded it is told, wherever the file was.
import { systemScope, withScope, type Tx } from '../../db/scope';
import { cancelForFile } from '../acknowledgments/acknowledgments.service';
import { writeAudit } from '../audit/audit.service';
import { logger } from '../logger';
import { notify } from '../notifications/notify';
import type { RecordType } from '../registry/record-types';
import { detachLink, fileChanged } from './attach';
import { planFileReminders } from './file-reminders';
import { placeOf, SYSTEM_FILE_ACTOR } from './places';
import { fileStorage } from './storage';

const REASON = 'virus found';

/** The page of the record a file was on, for the message; null when the record has none or is gone. */
async function hrefOf(tx: Tx, link: { entityType: string; entityId: string }): Promise<string | null> {
  if (link.entityType === 'Task') return `/tasks/${link.entityId}`;
  if (link.entityType === 'Unit') return `/settings/hotels/${link.entityId}`;
  if (link.entityType === 'Processor') return `/settings/processors?open=${link.entityId}`;
  if (link.entityType === 'Comment') {
    const comment = await tx.comment.findUnique({ where: { id: link.entityId }, select: { entityType: true, entityId: true } });
    return comment?.entityType === 'Task' ? `/tasks/${comment.entityId}?comments=1` : null;
  }
  if (link.entityType === 'ChecklistItem') {
    const item = await tx.checklistItem.findUnique({ where: { id: link.entityId }, select: { run: { select: { taskId: true } } } });
    return item ? `/tasks/${item.run.taskId}/checklist` : null;
  }
  return null;
}

export async function removeInfected(
  blob: { id: string; unitId: string; storageKey: string },
  signature: string,
  now: Date,
): Promise<void> {
  await withScope(systemScope('files: virus found'), async (tx) => {
    const marked = await tx.fileBlob.updateMany({
      where: { id: blob.id, scanStatus: 'PENDING' },
      data: { scanStatus: 'INFECTED', scannedAt: now, scanResult: signature, purgedAt: now },
    });
    if (marked.count === 0) return;
    const versions = await tx.fileVersion.findMany({
      where: { blobId: blob.id },
      select: { id: true, fileId: true, versionNo: true, originalFileName: true, uploadedById: true },
      orderBy: [{ fileId: 'asc' }, { versionNo: 'asc' }],
    });
    for (const version of versions) {
      const file = await tx.file.findUniqueOrThrow({ where: { id: version.fileId }, select: { unitId: true, currentVersionId: true } });
      const links = await tx.fileLink.findMany({
        where: { fileId: version.fileId, unlinkedAt: null },
        select: { id: true, fileId: true, entityType: true, entityId: true, purpose: true, unitId: true },
        orderBy: { linkedAt: 'asc' },
      });
      // FL-13: the latest other version whose content is usable or still being checked.
      const fallback = await tx.fileVersion.findFirst({
        where: {
          fileId: version.fileId,
          id: { not: version.id },
          blob: { scanStatus: { in: ['CLEAN', 'NOT_SCANNED', 'PENDING'] }, purgedAt: null },
        },
        orderBy: { versionNo: 'desc' },
        select: { id: true, versionNo: true, validUntil: true },
      });
      const where = links[0] ? await hrefOf(tx, links[0]) : null;
      if (fallback) {
        if (file.currentVersionId === version.id) {
          // Review 05, F-38: the file takes the date of the version it returns to; its reminders follow.
          await tx.file.update({ where: { id: version.fileId }, data: { currentVersionId: fallback.id, validUntil: fallback.validUntil } });
          await planFileReminders(tx, version.fileId, new Date());
        }
        await writeAudit(tx, SYSTEM_FILE_ACTOR.actor, {
          unitId: file.unitId,
          module: 'platform',
          entityType: 'File',
          entityId: version.fileId,
          action: 'UPDATE',
          changes: [{ field: 'version', old: version.versionNo, new: fallback.versionNo }],
          reason: REASON,
        });
        // Nobody confirms a version that is gone: what was open for it is closed.
        await cancelForFile(tx, version.fileId, REASON, now, version.versionNo);
        await fileChanged(tx, SYSTEM_FILE_ACTOR, version.fileId);
      } else {
        for (const link of links) {
          // A place the code no longer knows keeps its link: nothing can be run for it.
          try {
            placeOf(link.entityType, link.purpose);
          } catch {
            continue;
          }
          await detachLink(tx, SYSTEM_FILE_ACTOR, link, { reason: REASON, now, fileName: version.originalFileName, bySystem: true });
        }
      }
      if (version.uploadedById) {
        // The uploader's own message: it opens for them whatever the record was (a task, a logo, a comment).
        await notify(tx, {
          event: 'files.upload.infected',
          recordType: (links[0]?.entityType === 'Task' ? 'Task' : 'User') as RecordType,
          recordId: links[0]?.entityType === 'Task' ? links[0].entityId : version.uploadedById,
          unitId: links[0]?.unitId ?? file.unitId,
          recipients: { users: [version.uploadedById] },
          actorUserId: null,
          params: { name: version.originalFileName, kept: fallback ? 'yes' : 'no', ...(where ? { href: where } : {}) },
          dedupeKey: `infected:${version.id}`,
        });
      }
      // A processor's document: who keeps the register is told too, on the processor.
      for (const link of links.filter((entry) => entry.entityType === 'Processor')) {
        await notify(tx, {
          event: 'files.upload.infected',
          recordType: 'Processor',
          recordId: link.entityId,
          unitId: null,
          recipients: { groupHolders: { right: 'admin.processors_manage' } },
          actorUserId: null,
          params: { name: version.originalFileName, kept: fallback ? 'yes' : 'no', href: `/settings/processors?open=${link.entityId}` },
          dedupeKey: `infected:${version.id}`,
        });
      }
    }
  });
  await fileStorage().remove(blob.storageKey);
  logger.warn({ blobId: blob.id, unitId: blob.unitId, signature }, 'virus found in an upload; removed');
}
