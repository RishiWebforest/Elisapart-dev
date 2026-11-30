// Rule X-20 (review 04, decision 7): a file comes onto a record through one function and leaves through
// one function, whoever or whatever causes it. An upload and "use the existing file" both end in
// `attachFile`; a removal by a person and a removal because a virus was found both end in `detachLink`.
// What a place does when a file comes or goes (a logo is set or cleared, a processor is looked at again),
// the limit of files, the kind of file, open confirmation requests and reminders are decided here and
// nowhere else, so a second way in or out cannot skip them.
import type { Tx } from '../../db/scope';
import { isUniqueViolation } from '../../db/conflicts';
import { cancelForFile } from '../acknowledgments/acknowledgments.service';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { newId } from '../ids';
import type { RecordType } from '../registry/record-types';
import { FILE_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { kindOfMime, type FileKindKey } from './catalogue';
import { endFileReminders } from './file-reminders';
import { placeOf, type FileActor, type FilePlace } from './places';

export interface LinkTarget {
  entityType: string;
  entityId: string;
  purpose: string;
}

/** The kinds a place takes: its own list, or the central setting (UP-1). */
export async function kindsOf(tx: Tx, place: FilePlace): Promise<FileKindKey[]> {
  return place.kinds ? [...place.kinds] : await getSetting(tx, FILE_SETTINGS.allowedKinds);
}

/**
 * One at a time per record and purpose: two files that arrive at the same moment are counted one after
 * the other, so the limit of a place holds and the same file is linked once.
 */
async function lockPlace(tx: Tx, link: LinkTarget): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`files:${link.entityType}:${link.entityId}:${link.purpose}`}))`;
}

/**
 * A file comes onto a record. Checks the place's limit and that the file's real content is a kind the
 * place takes, links it once, writes the record's history and runs the place's own step. Returns the link.
 */
export async function attachFile(
  tx: Tx,
  by: FileActor,
  place: FilePlace,
  link: LinkTarget,
  unitId: string,
  fileId: string,
): Promise<string> {
  await lockPlace(tx, link);
  const existing = await tx.fileLink.findFirst({ where: { fileId, ...link, unlinkedAt: null }, select: { id: true } });
  if (existing) return existing.id;
  if (place.maxFiles !== undefined) {
    const count = await tx.fileLink.count({ where: { ...link, unlinkedAt: null } });
    if (count >= place.maxFiles) throw new AppError('INVALID_STATE', 409, `At most ${place.maxFiles} files here.`);
  }
  const file = await tx.file.findUniqueOrThrow({
    where: { id: fileId },
    select: { title: true, currentVersion: { select: { blob: { select: { mimeType: true } } } } },
  });
  // The kind of the content itself, not of a name that was announced (review 04, F-12).
  const kind = file.currentVersion ? kindOfMime(file.currentVersion.blob.mimeType) : undefined;
  const allowed = await kindsOf(tx, place);
  if (!kind || !allowed.includes(kind.key)) {
    throw new AppError('FILE_TYPE_NOT_ALLOWED', 422, 'This kind of file is not allowed here.', [
      { field: 'fileName', code: allowed.join(','), message: 'Allowed kinds' },
    ]);
  }
  const id = newId();
  try {
    await tx.fileLink.create({ data: { id, unitId, fileId, ...link, linkedById: by.userId } });
  } catch (error) {
    // The lock above makes this unreachable for two attaches; kept for a link made by another path.
    if (isUniqueViolation(error)) throw new AppError('INVALID_STATE', 409, 'This file is on the record already.');
    throw error;
  }
  await writeAudit(tx, by.actor, {
    unitId,
    module: 'platform',
    entityType: link.entityType as RecordType,
    entityId: link.entityId,
    action: 'LINK',
    changes: [{ field: 'file', old: null, new: file.title }],
  });
  if (place.onLinked) await place.onLinked(tx, by, link.entityId, fileId);
  return id;
}

/**
 * A file leaves a record. Marks the link, runs the place's own step, closes what hangs on the file once
 * it is on no record any more (its reminders, open "read and understood" requests), and writes the
 * record's history under the record's own module.
 */
export async function detachLink(
  tx: Tx,
  by: FileActor,
  link: { id: string; fileId: string; entityType: string; entityId: string; purpose: string; unitId: string },
  options: { reason: string | null; now: Date; fileName: string; bySystem?: boolean },
): Promise<void> {
  const place = placeOf(link.entityType, link.purpose);
  await tx.fileLink.update({
    where: { id: link.id },
    data: { unlinkedAt: options.now, unlinkedById: options.bySystem ? null : by.userId, unlinkReason: options.reason },
  });
  if (place.onUnlinked) await place.onUnlinked(tx, by, link.entityId, link.fileId);
  if ((await tx.fileLink.count({ where: { fileId: link.fileId, unlinkedAt: null } })) === 0) {
    const why = options.reason ?? 'removed from its records';
    // On no record any more: its validity reminders stop (VD-2), and nobody needs to confirm it (AK-6).
    await endFileReminders(tx, link.fileId, why);
    await cancelForFile(tx, link.fileId, why, options.now);
  }
  await writeAudit(tx, by.actor, {
    unitId: link.unitId,
    module: place.module,
    entityType: place.recordType,
    entityId: link.entityId,
    action: 'UNLINK',
    changes: [{ field: 'file', old: options.fileName, new: null }],
    ...(options.reason ? { reason: options.reason } : {}),
  });
}

/**
 * The usable content of a file changed (its virus check finished, or a version was taken out): every
 * place the file is on gets to look again.
 */
export async function fileChanged(tx: Tx, by: FileActor, fileId: string): Promise<void> {
  const links = await tx.fileLink.findMany({
    where: { fileId, unlinkedAt: null },
    select: { entityType: true, entityId: true, purpose: true },
  });
  for (const link of links) {
    const place = placeOf(link.entityType, link.purpose);
    if (place.onChanged) await place.onChanged(tx, by, link.entityId, fileId);
  }
}
