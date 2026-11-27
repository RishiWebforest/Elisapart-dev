// A stored file in which the scanner found a virus (UP-5): marked, taken off every record it is on,
// and removed from storage; the person who uploaded it is told, and each record's history says so.
import { systemScope, withScope } from '../../db/scope';
import { SYSTEM_ACTOR } from '../actor';
import { writeAudit } from '../audit/audit.service';
import { logger } from '../logger';
import { notify } from '../notifications/notify';
import { cancelReminders } from '../notifications/reminders.service';
import type { RecordType } from '../registry/record-types';
import { fileStorage } from './storage';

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
      select: { id: true, fileId: true, originalFileName: true, uploadedById: true },
    });
    for (const version of versions) {
      const links = await tx.fileLink.findMany({
        where: { fileId: version.fileId, unlinkedAt: null },
        select: { id: true, entityType: true, entityId: true, unitId: true },
      });
      // A logo with a virus is no logo any more; the file's reminders stop.
      await tx.unitBranding.updateMany({ where: { logoFileId: version.fileId }, data: { logoFileId: null } });
      await tx.unitBranding.updateMany({ where: { logoDarkFileId: version.fileId }, data: { logoDarkFileId: null } });
      await cancelReminders(tx, 'File', version.fileId, 'virus found');
      for (const link of links) {
        await tx.fileLink.update({ where: { id: link.id }, data: { unlinkedAt: now, unlinkReason: 'virus found' } });
        await writeAudit(tx, SYSTEM_ACTOR, {
          unitId: link.unitId,
          module: 'platform',
          entityType: link.entityType as RecordType,
          entityId: link.entityId,
          action: 'UNLINK',
          changes: [{ field: 'file', old: version.originalFileName, new: null }],
          reason: 'virus found',
        });
        if (version.uploadedById) {
          await notify(tx, {
            event: 'files.upload.infected',
            recordType: link.entityType as RecordType,
            recordId: link.entityId,
            unitId: link.unitId,
            recipients: { users: [version.uploadedById] },
            actorUserId: null,
            params: { name: version.originalFileName },
            dedupeKey: `infected:${version.id}`,
          });
        }
      }
    }
  });
  await fileStorage().remove(blob.storageKey);
  logger.warn({ blobId: blob.id, unitId: blob.unitId, signature }, 'virus found in an upload; removed');
}
