// The file service (slice 2c; PLAT-22 to PLAT-26): a record's files, the upload in two calls, the
// download. Rules FL-1 to FL-11 and UP-1 to UP-5 of docs/plans/shared-services-2c.md.
//
// An upload is two calls, both safe to repeat with the id the page made (UP-2):
// 1. `announceUpload`: name, size, hash, where it goes. Refuses what is too large or of a kind not
//    allowed before a byte travels, and offers the file that is already there (UP-3).
// 2. `uploadContent`: the bytes. They must be what was announced; the kind is read from the content.
//    The bytes are stored first (outside any transaction, AGENT.md §4), then the rows are written in one
//    transaction, and the virus check is queued in it.
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { recordSensitiveAccess, writeAudit } from '../audit/audit.service';
import { berlinDate, berlinTime } from '../dates';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { newId } from '../ids';
import { enqueue, QUEUES } from '../jobs';
import { isUuid } from '../lists';
import { notifyOnce } from '../notifications/notify';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { FILE_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { FILE_KINDS, kindOfMime, type FileKindKey } from './catalogue';
import { detectKind, endingFits } from './detect';
import { attachFile, detachLink, fileChanged, kindsOf } from './attach';
import { FILE_PLACES, fileActorOf, placeOf, SYSTEM_FILE_ACTOR, type FilePlace, type PlaceRecord } from './places';
import { scanner } from './scanner';
import { captureError } from '../error-log/capture';
import { checkValidity, documentTypesFor, rulesOfKeptType, usableType, type DocumentTypeOption } from './document-types';
import { askAgainForVersion } from '../acknowledgments/acknowledgments.service';
import { planFileReminders } from './file-reminders';
import { blobKey, fileStorage, pageName, previewKey, THUMBNAIL } from './storage';

/** Prisma's byte columns take a plain Uint8Array. */
const bytesOf = (buffer: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(buffer);

const UPLOAD = 'platform.files_upload';
const DOWNLOAD = 'platform.files_download';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const denied = (message: string) => new AppError('PERMISSION_DENIED', 403, message);
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ field, code, message }]);

/** Does the person hold the right for all records in the hotel (a "summary only" grant does not count)? */
function holdsAll(ctx: AuthContext, key: string, unitId: string): boolean {
  const info = ctx.grants.units.get(unitId)?.get(key);
  return info !== undefined && info.missing.length === 0 && info.scopes.includes('ALL');
}

export interface UploadLimits {
  maxBytes: number;
  kinds: Array<{ key: FileKindKey; mime: string; endings: readonly string[] }>;
  /** DT-1: the types a file here can have, and which to start with (by the kind of the files). */
  documentTypes: DocumentTypeOption[];
  defaultType: { image: string | null; other: string | null };
}

async function limitsOf(tx: Tx, place: FilePlace, unitId: string): Promise<UploadLimits> {
  const kinds = await kindsOf(tx, place);
  const documentTypes = await documentTypesFor(tx, unitId);
  const byCode = (code: string) => documentTypes.find((type) => type.code === code)?.id ?? null;
  return {
    maxBytes: await getSetting(tx, FILE_SETTINGS.maxBytes),
    kinds: kinds.map((key) => ({ key, mime: FILE_KINDS[key].mime, endings: FILE_KINDS[key].endings })),
    documentTypes,
    defaultType: { image: byCode(place.defaultType.image), other: byCode(place.defaultType.other) },
  };
}

// ── Tiles ────────────────────────────────────────────────────────────────

export type FileState = 'checking' | 'ready' | 'not-checked';

export interface FileTile {
  id: string;
  linkId: string;
  title: string;
  kind: FileKindKey | null;
  icon: 'image' | 'pdf' | 'document' | 'sheet';
  sizeBytes: number;
  versionNo: number;
  uploadedAt: string;
  uploadedBy: string | null;
  /** The reader uploaded the current version. */
  mine: boolean;
  state: FileState;
  tags: string[];
  /** The small picture, once made (PV-1). */
  thumbnail: string | null;
  /** The pictures are still being made: the screen looks again. */
  previewPending: boolean;
}

const tileSelect = {
  id: true,
  file: {
    select: {
      id: true,
      title: true,
      tags: true,
      currentVersion: {
        select: {
          versionNo: true,
          uploadedAt: true,
          uploadedById: true,
          previewStatus: true,
          uploadedBy: { select: { displayName: true } },
          blob: { select: { sizeBytes: true, mimeType: true, scanStatus: true } },
        },
      },
    },
  },
} as const;

type TileRow = Prisma.FileLinkGetPayload<{ select: typeof tileSelect }>;

const stateOf = (scan: string): FileState => (scan === 'CLEAN' ? 'ready' : scan === 'NOT_SCANNED' ? 'not-checked' : 'checking');

function tileOf(row: TileRow, ctx: AuthContext): FileTile | null {
  const version = row.file.currentVersion;
  if (!version) return null;
  const kind = kindOfMime(version.blob.mimeType);
  return {
    id: row.file.id,
    linkId: row.id,
    title: row.file.title,
    kind: kind?.key ?? null,
    icon: kind?.icon ?? 'document',
    sizeBytes: Number(version.blob.sizeBytes),
    versionNo: version.versionNo,
    uploadedAt: version.uploadedAt.toISOString(),
    uploadedBy: version.uploadedBy?.displayName ?? null,
    mine: version.uploadedById === ctx.principal.userId,
    state: stateOf(version.blob.scanStatus),
    tags: row.file.tags,
    thumbnail: version.previewStatus === 'READY' ? `/api/v1/files/${row.file.id}/versions/${version.versionNo}/thumbnail` : null,
    previewPending: version.previewStatus === 'PENDING',
  };
}

export interface RecordFiles {
  files: FileTile[];
  /** What the reader may do here, and the limits the upload dialog shows. */
  may: { add: boolean };
  limits: UploadLimits;
}

/** The files on a record (FL-1): whoever may see the record sees them. */
export async function recordFiles(ctx: AuthContext, recordType: string, recordId: string, purpose = 'attachment'): Promise<RecordFiles> {
  const place = placeOf(recordType, purpose);
  if (!isUuid(recordId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const record = await place.load(tx, ctx, recordId);
    const rows = await tx.fileLink.findMany({
      where: { entityType: recordType, entityId: recordId, purpose, unlinkedAt: null },
      select: tileSelect,
      orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
    });
    return {
      files: rows.flatMap((row) => tileOf(row, ctx) ?? []),
      may: { add: !ctx.viewAs && record.open && holdsAll(ctx, UPLOAD, record.unitId) && (!place.addRequiresManage || record.manage) },
      limits: await limitsOf(tx, place, record.unitId),
    };
  });
}

/**
 * Step 3, part 2: the tiles of the files on several records of one place, for a module that has already
 * checked that the reader may see each record (the personnel file checks each document by its own rule).
 */
export async function tilesOn(
  tx: Tx,
  ctx: AuthContext,
  recordType: string,
  recordIds: readonly string[],
  purpose: string,
): Promise<Map<string, FileTile>> {
  if (recordIds.length === 0) return new Map();
  const rows = await tx.fileLink.findMany({
    where: { entityType: recordType, entityId: { in: [...recordIds] }, purpose, unlinkedAt: null },
    select: { ...tileSelect, entityId: true },
    orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
  });
  const tiles = new Map<string, FileTile>();
  for (const row of rows) {
    const tile = tileOf(row, ctx);
    if (tile) tiles.set(row.entityId, tile);
  }
  return tiles;
}

// ── Upload ───────────────────────────────────────────────────────────────

export interface AnnounceInput {
  fileName: string;
  sizeBytes: number;
  /** SHA-256 of the content, hex. */
  sha256: string;
  /** A record (a new file) or a file (a new version of it). */
  target: { recordType: string; recordId: string; purpose?: string } | { fileId: string };
  title?: string | null;
  tags?: string[];
  note?: string | null;
  source?: 'UPLOAD' | 'CAMERA';
  /** DT-1: a value of the list `document-type` usable in the hotel (a new file only). */
  documentTypeId?: string | null;
  /** YYYY-MM-DD, as the document type wants it (VD-1: a new version asks for a new date). */
  validUntil?: string | null;
  /** UP-3: `ask` (default) answers with the file that is already there; `link` links it; `new` uploads anyway. */
  onDuplicate?: 'ask' | 'link' | 'new';
}

export interface DuplicateOffer {
  fileId: string;
  title: string;
  uploadedAt: string;
  uploadedBy: string | null;
  /** The records the reader may see that it is on. */
  records: string[];
}

export type AnnounceResult =
  | { status: 'ready'; uploadId: string }
  | { status: 'duplicate'; duplicate: DuplicateOffer }
  | { status: 'linked'; file: FileTile }
  | { status: 'completed'; file: FileTile };

const cleanName = (name: string) => name.normalize('NFC').trim();

function checkName(fileName: string): string {
  const name = cleanName(fileName);
  // eslint-disable-next-line no-control-regex -- control characters are refused in names
  if (name.length === 0 || name.length > 200 || /[/\\\u0000-\u001f]/.test(name)) {
    throw invalid('fileName', 'invalid_name', 'A file name of 1 to 200 characters without slashes.');
  }
  return name;
}

function cleanTags(tags: readonly string[] | undefined): string[] {
  const clean = [...new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))];
  if (clean.length > 20 || clean.some((tag) => tag.length > 40)) throw invalid('tags', 'too_many', 'At most 20 tags of 40 characters.');
  return clean;
}

/** The records a file is on that the reader may see, with their place. Empty: the reader may not see the file (FL-1). */
export async function visibleLinks(tx: Tx, ctx: AuthContext, fileId: string) {
  const links = await tx.fileLink.findMany({
    where: { fileId, unlinkedAt: null },
    select: { id: true, entityType: true, entityId: true, purpose: true },
    orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
  });
  const seen: Array<{ link: (typeof links)[number]; place: FilePlace; record: PlaceRecord }> = [];
  for (const link of links) {
    const place = placeOf(link.entityType, link.purpose);
    try {
      seen.push({ link, place, record: await place.load(tx, ctx, link.entityId) });
    } catch (error) {
      if (error instanceof AppError) continue;
      throw error;
    }
  }
  return seen;
}

/** Where an upload goes, checked as the person: the place, the record, and the file for a new version (FL-3, FL-6). */
async function resolveTarget(tx: Tx, ctx: AuthContext, target: AnnounceInput['target']) {
  if ('fileId' in target) {
    if (!isUuid(target.fileId)) throw notFound();
    const seen = await visibleLinks(tx, ctx, target.fileId);
    const first = seen[0];
    if (!first) throw notFound();
    const file = await tx.file.findUniqueOrThrow({ where: { id: target.fileId }, select: { unitId: true, uploadedById: true } });
    // FL-6 (OQ-39): a new version needs the right to download too.
    if (!holdsAll(ctx, DOWNLOAD, file.unitId)) throw denied('A new version needs the right to download files.');
    // Review 05, F-02 (decision 3): a new version changes the file on every record it sits on, so the person
    // needs the right to add there on each of them, also on records they cannot see.
    const all = await tx.fileLink.count({ where: { fileId: target.fileId, unlinkedAt: null } });
    if (all !== seen.length) throw denied('This file sits on a record you cannot change.');
    for (const entry of seen) {
      const refusal = mayAdd(ctx, entry.record, entry.place);
      if (refusal) throw refusal;
    }
    return { place: first.place, record: first.record, unitId: file.unitId, fileId: target.fileId, link: null };
  }
  const purpose = target.purpose ?? 'attachment';
  const place = placeOf(target.recordType, purpose);
  if (!isUuid(target.recordId)) throw notFound();
  const record = await place.load(tx, ctx, target.recordId);
  if (place.maxFiles !== undefined) {
    const count = await tx.fileLink.count({
      where: { entityType: place.recordType, entityId: target.recordId, purpose, unlinkedAt: null },
    });
    if (count >= place.maxFiles) throw new AppError('INVALID_STATE', 409, `At most ${place.maxFiles} files here.`);
  }
  if (!place.many) {
    // One file here (a logo): a second upload is a new version of it ("Replace").
    const existing = await tx.fileLink.findFirst({
      where: { entityType: place.recordType, entityId: target.recordId, purpose, unlinkedAt: null },
      select: { fileId: true },
    });
    if (existing) return { place, record, unitId: record.unitId, fileId: existing.fileId, link: null };
  }
  return {
    place,
    record,
    unitId: record.unitId,
    fileId: null,
    link: { entityType: place.recordType, entityId: target.recordId, purpose },
  };
}

/** Why this person may not add a file to the record (UP-2, FL-3), or null. One rule for the upload and for what the viewer offers. */
function mayAdd(ctx: AuthContext, record: PlaceRecord | undefined, place?: FilePlace): AppError | null {
  if (!record) return notFound();
  if (!holdsAll(ctx, UPLOAD, record.unitId)) return denied('Uploading files needs the right to upload.');
  if (place?.addRequiresManage && !record.manage) return denied('Only who manages this record may add files here.');
  if (!record.open) return new AppError('INVALID_STATE', 409, 'This record takes no more files.');
  return null;
}

function assertMayAdd(ctx: AuthContext, record: PlaceRecord, place?: FilePlace): void {
  const refusal = mayAdd(ctx, record, place);
  if (refusal) throw refusal;
}

async function tileByLink(tx: Tx, ctx: AuthContext, linkId: string): Promise<FileTile> {
  const row = await tx.fileLink.findUniqueOrThrow({ where: { id: linkId }, select: tileSelect });
  const tile = tileOf(row, ctx);
  if (!tile) throw notFound();
  return tile;
}

/** Links a file that is already stored to a record, once (UP-3). */
/** UP-3: a file with the same content on a record the reader may see in this hotel. */
async function findDuplicate(tx: Tx, ctx: AuthContext, unitId: string, sha: Buffer): Promise<DuplicateOffer | null> {
  const blob = await tx.fileBlob.findFirst({
    where: { unitId, sha256: bytesOf(sha), purgedAt: null, scanStatus: { not: 'INFECTED' } },
    select: { id: true },
  });
  if (!blob) return null;
  const files = await tx.file.findMany({
    where: { unitId, currentVersion: { blobId: blob.id } },
    select: {
      id: true,
      title: true,
      currentVersion: { select: { uploadedAt: true, uploadedBy: { select: { displayName: true } } } },
    },
    orderBy: { createdAt: 'asc' },
  });
  for (const file of files) {
    const seen = await visibleLinks(tx, ctx, file.id);
    if (seen.length === 0) continue;
    // Review 05, F-02 (decision 3): a file that sits on a one-file place (a personnel document, a logo, a
    // processor's document) is never offered for another record, whoever sees it.
    const places = await tx.fileLink.findMany({
      where: { fileId: file.id, unlinkedAt: null },
      select: { entityType: true, purpose: true },
    });
    if (places.some((link) => !placeOf(link.entityType, link.purpose).many)) continue;
    return {
      fileId: file.id,
      title: file.title,
      uploadedAt: file.currentVersion?.uploadedAt.toISOString() ?? '',
      uploadedBy: file.currentVersion?.uploadedBy?.displayName ?? null,
      records: seen.map((entry) => entry.record.label),
    };
  }
  return null;
}

/** Step 1 of an upload (UP-1, UP-2, UP-3, UP-4). The same call again answers the same. */
export async function announceUpload(ctx: AuthContext, uploadId: string, input: AnnounceInput): Promise<AnnounceResult> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(uploadId)) throw notFound();
  const fileName = checkName(input.fileName);
  const tags = cleanTags(input.tags);
  if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw invalid('sha256', 'invalid', 'The fingerprint of the content is not valid.');
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0) throw invalid('sizeBytes', 'empty', 'The file is empty.');
  const sha = Buffer.from(input.sha256, 'hex');
  const userId = ctx.principal.userId;
  return withScope(scopeOf(ctx), async (tx) => {
    const again = await tx.uploadSession.findUnique({
      where: { id: uploadId },
      select: { status: true, resultFileId: true, userId: true, expiresAt: true },
    });
    if (again && again.userId !== userId) throw notFound();
    if (again?.status === 'COMPLETED' && again.resultFileId) {
      const link = await tx.fileLink.findFirst({ where: { fileId: again.resultFileId, unlinkedAt: null }, select: { id: true } });
      if (link) return { status: 'completed' as const, file: await tileByLink(tx, ctx, link.id) };
    }
    if (again?.status === 'CREATED' && again.expiresAt > ctx.now) return { status: 'ready' as const, uploadId };
    // An upload whose time ran out, or that failed, is announced again by "retry" under the same id: it is
    // checked as a new one below and its session renewed (X-19: never a second row under the id).

    const target = await resolveTarget(tx, ctx, input.target);
    assertMayAdd(ctx, target.record, target.place);
    const limits = await limitsOf(tx, target.place, target.unitId);
    if (input.sizeBytes > limits.maxBytes) {
      throw new AppError('FILE_TOO_LARGE', 413, 'The file is larger than allowed.', [
        { field: 'sizeBytes', code: String(limits.maxBytes), message: 'Largest size in bytes' },
      ]);
    }
    const kind = limits.kinds.find((entry) => entry.endings.some((ending) => fileName.toLowerCase().endsWith(ending)));
    if (!kind) {
      throw new AppError('FILE_TYPE_NOT_ALLOWED', 422, 'This kind of file is not allowed here.', [
        { field: 'fileName', code: limits.kinds.map((entry) => entry.key).join(','), message: 'Allowed kinds' },
      ]);
    }

    // UP-3: "use the existing file" is offered only where a record holds several files. A place with one
    // file (a logo, a processor's document) always gets a file of its own, so two records never share one
    // (review 04, F-12); the content is still stored once.
    if (target.link && target.place.many) {
      const choice = input.onDuplicate ?? 'ask';
      if (choice !== 'new') {
        const duplicate = await findDuplicate(tx, ctx, target.unitId, sha);
        if (duplicate && choice === 'ask') return { status: 'duplicate' as const, duplicate };
        if (duplicate && choice === 'link') {
          // X-20: the same way in as an upload.
          const linkId = await attachFile(tx, fileActorOf(ctx, target.unitId), target.place, target.link, target.unitId, duplicate.fileId);
          return { status: 'linked' as const, file: await tileByLink(tx, ctx, linkId) };
        }
      }
    }

    const typed = await typeOfUpload(tx, target, input);
    const minutes = await getSetting(tx, FILE_SETTINGS.uploadMinutes);
    const session = {
      userId,
      targetUnitId: target.unitId,
      fileName,
      declaredSize: BigInt(input.sizeBytes),
      declaredSha256: bytesOf(sha),
      targetFileId: target.fileId,
      targetEntityType: target.link?.entityType ?? null,
      targetEntityId: target.link?.entityId ?? null,
      targetPurpose: target.link?.purpose ?? null,
      metadata: {
        title: input.title?.trim() || null,
        tags,
        note: input.note?.trim() || null,
        source: input.source ?? 'UPLOAD',
        documentTypeId: typed.documentTypeId,
        validUntil: typed.validUntil,
        retentionCategory: typed.retentionCategory,
      },
      expiresAt: new Date(ctx.now.getTime() + minutes * 60_000),
    };
    if (again) await tx.uploadSession.update({ where: { id: uploadId }, data: { ...session, status: 'CREATED' } });
    else await tx.uploadSession.create({ data: { id: uploadId, ...session } });
    return { status: 'ready' as const, uploadId };
  }).catch((error: unknown) =>
    // X-19: announced twice at the same moment (the second finds the first), or the id of another person's
    // upload, which this person's scope hides.
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.uploadSession.findUnique({ where: { id: uploadId }, select: { userId: true } });
        return row && row.userId === userId ? { status: 'ready' as const, uploadId } : null;
      }),
    ),
  );
}

/**
 * UP-6 (review 04, F-11): what an upload is expected to send, asked before its content is read. The upload
 * was announced by this person, is still open, and the person may upload in that hotel; then at most the
 * announced size is read. `done`: the content arrived before (the same request again): nothing is read.
 */
export async function uploadExpectation(ctx: AuthContext, uploadId: string): Promise<{ sizeBytes: number; done: boolean }> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(uploadId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const session = await tx.uploadSession.findUnique({
      where: { id: uploadId },
      select: { userId: true, status: true, expiresAt: true, declaredSize: true, targetUnitId: true },
    });
    if (!session || session.userId !== ctx.principal.userId) throw notFound();
    const sizeBytes = Number(session.declaredSize);
    if (session.status === 'COMPLETED') return { sizeBytes, done: true };
    if (session.status !== 'CREATED' || session.expiresAt <= ctx.now)
      throw new AppError('INVALID_STATE', 409, 'This upload has expired. Start it again.');
    if (!holdsAll(ctx, UPLOAD, session.targetUnitId)) throw denied('Uploading files needs the right to upload.');
    return { sizeBytes, done: false };
  });
}

interface SessionMeta {
  title: string | null;
  tags: string[];
  note: string | null;
  source: 'UPLOAD' | 'CAMERA';
  documentTypeId: string | null;
  validUntil: string | null;
  retentionCategory: string | null;
}

/**
 * DT-1, VD-1: the document type of a new file and its validity date; for a new version the file's type
 * decides about the date (a new version asks for a new one).
 */
async function typeOfUpload(
  tx: Tx,
  target: { fileId: string | null; unitId: string },
  input: Pick<AnnounceInput, 'documentTypeId' | 'validUntil'>,
): Promise<{ documentTypeId: string | null; validUntil: string | null; retentionCategory: string | null }> {
  if (target.fileId) {
    const file = await tx.file.findUniqueOrThrow({ where: { id: target.fileId }, select: { documentTypeId: true } });
    if (!file.documentTypeId)
      return { documentTypeId: null, validUntil: checkValidity({ validity: 'NONE' }, input.validUntil), retentionCategory: null };
    // FL-12: the file keeps its type, also one that was deactivated since.
    const rules = await rulesOfKeptType(tx, file.documentTypeId);
    return {
      documentTypeId: file.documentTypeId,
      validUntil: checkValidity(rules, input.validUntil),
      retentionCategory: rules.retentionCategory,
    };
  }
  if (!input.documentTypeId)
    return { documentTypeId: null, validUntil: checkValidity({ validity: 'NONE' }, input.validUntil), retentionCategory: null };
  const rules = await usableType(tx, target.unitId, input.documentTypeId, 'documentTypeId');
  return {
    documentTypeId: input.documentTypeId,
    validUntil: checkValidity(rules, input.validUntil),
    retentionCategory: rules.retentionCategory,
  };
}

/**
 * A file place's lock: an upload of a new file takes it before it reads whether the place is open; a record whose state
 * closes the place takes it before changing that state (review 11 F-31: the decision of a correction), so an upload
 * at the same moment waits and is then refused.
 */
export async function lockFilePlace(tx: Tx, recordType: string, recordId: string, purpose = 'attachment'): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`files:${recordType}:${recordId}:${purpose}`}))`;
}

/** Step 2 of an upload: the bytes (UP-1, UP-2, FL-6, FL-11). The same call again returns the file. */
export async function uploadContent(ctx: AuthContext, uploadId: string, bytes: Buffer): Promise<FileTile> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(uploadId)) throw notFound();
  const userId = ctx.principal.userId;

  // Check what arrived, without writing anything.
  const checked = await withScope(scopeOf(ctx), async (tx) => {
    const session = await tx.uploadSession.findUnique({ where: { id: uploadId } });
    if (!session || session.userId !== userId) throw notFound();
    if (session.status === 'COMPLETED') return { done: session };
    if (session.status !== 'CREATED' || session.expiresAt <= ctx.now) {
      throw new AppError('INVALID_STATE', 409, 'This upload has expired. Start it again.');
    }
    const sha = createHash('sha256').update(bytes).digest();
    if (BigInt(bytes.length) !== session.declaredSize || !sha.equals(Buffer.from(session.declaredSha256))) {
      throw new AppError('UPLOAD_MISMATCH', 422, 'What arrived is not the file that was announced.');
    }
    const target = session.targetFileId
      ? await resolveTarget(tx, ctx, { fileId: session.targetFileId })
      : await resolveTarget(tx, ctx, {
          recordType: session.targetEntityType ?? '',
          recordId: session.targetEntityId ?? '',
          purpose: session.targetPurpose ?? 'attachment',
        });
    const allowed = await kindsOf(tx, target.place);
    const detected = detectKind(bytes, session.fileName);
    if ('refused' in detected || !allowed.includes(detected.kind.key) || !endingFits(detected.kind, session.fileName)) {
      throw new AppError('FILE_TYPE_NOT_ALLOWED', 422, 'The content of this file is not of a kind allowed here.', [
        { field: 'content', code: allowed.join(','), message: 'refused' in detected ? detected.refused : 'Allowed kinds' },
      ]);
    }
    return { done: null, unitId: session.targetUnitId, sha, kind: detected.kind };
  });
  if (checked.done) return completedTile(ctx, checked.done.id);

  // The bytes are stored before the rows: a name per hotel and content, so a repeat writes the same.
  const key = blobKey(checked.unitId, checked.sha.toString('hex'));
  const storage = fileStorage();
  if (!(await storage.exists(key))) await storage.put(key, bytes);
  const scanMode = scanner().name;

  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM upload_sessions WHERE id = ${uploadId}::uuid FOR UPDATE`;
    const session = await tx.uploadSession.findUniqueOrThrow({ where: { id: uploadId } });
    if (session.status === 'COMPLETED' && session.resultFileId) return completedTileIn(tx, ctx, session.resultFileId);
    if (session.status !== 'CREATED') throw new AppError('INVALID_STATE', 409, 'This upload has expired. Start it again.');
    // Review 05, F-23: the place's lock (the one `attachFile` takes) before "is a file there already?", so two
    // first uploads to a place that holds one file at the same moment end as one file with two versions.
    if (!session.targetFileId && session.targetEntityType && session.targetEntityId)
      await lockFilePlace(tx, session.targetEntityType, session.targetEntityId, session.targetPurpose ?? 'attachment');
    const target = session.targetFileId
      ? await resolveTarget(tx, ctx, { fileId: session.targetFileId })
      : await resolveTarget(tx, ctx, {
          recordType: session.targetEntityType ?? '',
          recordId: session.targetEntityId ?? '',
          purpose: session.targetPurpose ?? 'attachment',
        });
    assertMayAdd(ctx, target.record, target.place);
    const meta = session.metadata as unknown as SessionMeta;
    const unitId = session.targetUnitId;

    // FL-11: one stored object per content and hotel; two uploads at the same moment end with one.
    await tx.fileBlob.createMany({
      data: {
        id: newId(),
        unitId,
        sha256: bytesOf(checked.sha),
        sizeBytes: BigInt(bytes.length),
        mimeType: checked.kind.mime,
        storageKey: key,
        scanStatus: scanMode === 'none' ? 'NOT_SCANNED' : 'PENDING',
        scannedAt: scanMode === 'none' ? ctx.now : null,
      },
      skipDuplicates: true,
    });
    const blob = await tx.fileBlob.findFirstOrThrow({
      where: { unitId, sha256: bytesOf(checked.sha), purgedAt: null },
      select: { id: true, scanStatus: true },
    });

    const versionId = newId();
    let fileId: string;
    let linkId: string;
    if (target.fileId) {
      // FL-6: the file's row is locked first, so two new versions at the same moment get two numbers.
      fileId = target.fileId;
      await tx.$queryRaw`SELECT 1 AS locked FROM files WHERE id = ${fileId}::uuid FOR UPDATE`;
      const last = await tx.fileVersion.aggregate({ where: { fileId }, _max: { versionNo: true } });
      const versionNo = (last._max.versionNo ?? 0) + 1;
      await tx.fileVersion.create({
        data: {
          id: versionId,
          unitId,
          fileId,
          versionNo,
          blobId: blob.id,
          originalFileName: session.fileName,
          uploadedById: userId,
          changeNote: meta.note,
          validUntil: meta.validUntil ? new Date(`${meta.validUntil}T00:00:00Z`) : null,
        },
      });
      await tx.file.update({
        where: { id: fileId },
        data: {
          currentVersionId: versionId,
          // VD-1: a new version carries its own validity date (none when its type uses none).
          validUntil: meta.validUntil ? new Date(`${meta.validUntil}T00:00:00Z`) : null,
          version: { increment: 1 },
          updatedById: userId,
        },
      });
      await writeAudit(tx, actorOf(ctx, unitId), {
        unitId,
        module: 'platform',
        entityType: 'File',
        entityId: fileId,
        action: 'UPDATE',
        changes: [{ field: 'version', old: versionNo - 1, new: versionNo }],
        ...(meta.note ? { reason: meta.note } : {}),
      });
      // AK-5 (slice 2d): who was asked to confirm an earlier version is asked again for this one.
      await askAgainForVersion(tx, fileId, versionNo, userId, ctx.now);
      const link = await tx.fileLink.findFirst({ where: { fileId, unlinkedAt: null }, select: { id: true }, orderBy: { linkedAt: 'asc' } });
      linkId = link?.id ?? '';
    } else {
      fileId = newId();
      const title = meta.title || session.fileName;
      await tx.file.create({
        data: {
          id: fileId,
          unitId,
          title,
          tags: meta.tags,
          source: meta.source,
          documentTypeId: meta.documentTypeId ?? null,
          validUntil: meta.validUntil ? new Date(`${meta.validUntil}T00:00:00Z`) : null,
          uploadedById: userId,
          retentionCategoryKey: meta.retentionCategory ?? target.place.retentionCategory,
          createdById: userId,
          updatedById: userId,
        },
      });
      await tx.fileVersion.create({
        data: {
          id: versionId,
          unitId,
          fileId,
          versionNo: 1,
          blobId: blob.id,
          originalFileName: session.fileName,
          uploadedById: userId,
          changeNote: meta.note,
          validUntil: meta.validUntil ? new Date(`${meta.validUntil}T00:00:00Z`) : null,
        },
      });
      await tx.file.update({ where: { id: fileId }, data: { currentVersionId: versionId } });
      const link = target.link as NonNullable<typeof target.link>;
      linkId = await attachFile(tx, fileActorOf(ctx, unitId), target.place, link, unitId, fileId);
    }
    if (meta.validUntil || target.fileId) await planFileReminders(tx, fileId, ctx.now);
    await tx.uploadSession.update({
      where: { id: uploadId },
      data: { status: 'COMPLETED', resultFileId: fileId, resultVersionId: versionId, completedAt: ctx.now },
    });
    if (blob.scanStatus === 'PENDING') {
      await enqueue(tx, QUEUES.filesScan, { blobId: blob.id }, SCAN_JOB(blob.id));
    } else {
      // Checked already (the same content uploaded before), or no scanner: the pictures can be made now.
      await enqueue(tx, QUEUES.filesProcess, { versionId }, { retryLimit: 2 });
    }
    return tileByLink(tx, ctx, linkId);
  });
}

async function completedTileIn(tx: Tx, ctx: AuthContext, fileId: string): Promise<FileTile> {
  const link = await tx.fileLink.findFirst({ where: { fileId, unlinkedAt: null }, select: { id: true }, orderBy: { linkedAt: 'asc' } });
  if (!link) throw notFound();
  return tileByLink(tx, ctx, link.id);
}

async function completedTile(ctx: AuthContext, uploadId: string): Promise<FileTile> {
  return withScope(scopeOf(ctx), async (tx) => {
    const session = await tx.uploadSession.findUniqueOrThrow({ where: { id: uploadId }, select: { resultFileId: true } });
    if (!session.resultFileId) throw notFound();
    return completedTileIn(tx, ctx, session.resultFileId);
  });
}

// ── Download ─────────────────────────────────────────────────────────────

export interface FileContent {
  stream: Readable;
  sizeBytes: number;
  mime: string;
  fileName: string;
}

/**
 * The original of a version, for download (FL-1, FL-4, FL-5, FL-9): the reader may see the file, holds
 * the right to download in its hotel, and the check is done. Each download is written to the access log;
 * in a view as another person the log names the viewing admin.
 */
export async function openVersion(ctx: AuthContext, fileId: string, versionNo?: number): Promise<FileContent> {
  if (!isUuid(fileId)) throw notFound();
  const found = await withScope(scopeOf(ctx), async (tx) => {
    const seen = await visibleLinks(tx, ctx, fileId);
    const first = seen[0];
    if (!first) throw notFound();
    const file = await tx.file.findUniqueOrThrow({ where: { id: fileId }, select: { unitId: true, currentVersionId: true } });
    const version = await tx.fileVersion.findFirst({
      where: versionNo ? { fileId, versionNo } : { id: file.currentVersionId ?? '' },
      select: {
        id: true,
        unitId: true,
        originalFileName: true,
        previewStatus: true,
        blob: { select: { storageKey: true, sizeBytes: true, mimeType: true, scanStatus: true } },
      },
    });
    if (!version) throw notFound();
    if (!holdsAll(ctx, DOWNLOAD, file.unitId)) throw denied('Downloading files needs the right to download.');
    const scan = version.blob.scanStatus;
    if (scan === 'INFECTED' || scan === 'FAILED') throw notFound();
    if (scan === 'PENDING') throw new AppError('FILE_NOT_READY', 409, 'The file is still being checked.');
    // LG-1: an SVG may carry a program; its download is the picture made from it.
    if (version.blob.mimeType === 'image/svg+xml' && version.previewStatus !== 'READY') {
      throw new AppError('FILE_NOT_READY', 409, 'The picture of this drawing is not made yet.');
    }
    // Review 05, F-38: content the store has lost is not a download; it is not written to the access log
    // (the error is kept after the transaction, by `assertStored`).
    const key = version.blob.mimeType === 'image/svg+xml' ? previewKey(version.unitId, version.id, pageName(1)) : version.blob.storageKey;
    if (!(await fileStorage().exists(key))) return { ...version, missing: key };
    await recordSensitiveAccess(tx, {
      unitId: file.unitId,
      userId: ctx.viewAs?.adminUserId ?? ctx.principal.userId,
      accessType: 'DOWNLOAD_FILE',
      entityType: first.place.recordType,
      entityId: first.link.entityId,
      fileVersionId: version.id,
    });
    return { ...version, missing: null as string | null };
  });
  if (found.missing) await assertStored(ctx, found.missing, found.unitId);
  if (found.blob.mimeType === 'image/svg+xml') {
    const pictureKey = previewKey(found.unitId, found.id, pageName(1));
    await assertStored(ctx, pictureKey, found.unitId);
    const picture = await fileStorage().get(pictureKey);
    const { Readable } = await import('node:stream');
    return {
      stream: Readable.from([picture]),
      sizeBytes: picture.length,
      mime: 'image/webp',
      fileName: found.originalFileName.replace(/\.svg$/i, '') + '.webp',
    };
  }
  await assertStored(ctx, found.blob.storageKey, found.unitId);
  return {
    stream: await fileStorage().stream(found.blob.storageKey),
    sizeBytes: Number(found.blob.sizeBytes),
    mime: found.blob.mimeType,
    fileName: found.originalFileName,
  };
}

/**
 * FL-12 (review 04, F-20): content the database knows and the store does not have. Looked at before an
 * answer starts, so the person gets "not available" and not a download that breaks half way; kept as an
 * error for system administration (the store lost something).
 */
async function assertStored(ctx: AuthContext, key: string, unitId: string): Promise<void> {
  if (await fileStorage().exists(key)) return;
  await captureError({
    source: 'API',
    route: '/api/v1/files/[id]',
    error: new Error(`stored content is missing: ${key}`),
    userId: ctx.viewAs?.adminUserId ?? ctx.principal.userId,
    unitId,
  });
  throw new AppError('FILE_CONTENT_MISSING', 404, 'The content of this file is not available.');
}

// ── Jobs ─────────────────────────────────────────────────────────────────

/**
 * SC-2 (review 04, F-13): how the virus check of one content is tried. The wait between two tries doubles
 * from 30 seconds and is at most 15 minutes, so a file is checked soon after the scanner is back; after
 * 30 tries the hourly look (`sweepWaitingScans`) takes over.
 */
const SCAN_JOB = (blobId: string) => ({
  singletonKey: `scan:${blobId}`,
  retryLimit: 30,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 900,
});

/** The job `files.scan` (SC-1, UP-5). Throws while the scanner cannot be reached, so pg-boss tries again. */
export async function scanBlob(job: { blobId: string }): Promise<{ verdict: string }> {
  const blob = await withScope(systemScope('files: scan'), (tx) =>
    tx.fileBlob.findUnique({ where: { id: job.blobId }, select: { id: true, unitId: true, storageKey: true, scanStatus: true } }),
  );
  if (!blob || blob.scanStatus !== 'PENDING') return { verdict: 'nothing to do' };
  const answer = await scanner().scan(await fileStorage().get(blob.storageKey));
  if (answer.verdict === 'UNAVAILABLE') throw new Error(`virus scanner not reachable: ${answer.error}`);
  const now = new Date();
  if (answer.verdict === 'CLEAN' || answer.verdict === 'TOO_LARGE') {
    // SC-2: content the scanner does not take ends "not checked", as without a scanner: trying again changes nothing.
    const tooLarge = answer.verdict === 'TOO_LARGE';
    await withScope(systemScope('files: scan'), async (tx) => {
      const done = await tx.fileBlob.updateMany({
        where: { id: blob.id, scanStatus: 'PENDING' },
        data: tooLarge
          ? { scanStatus: 'NOT_SCANNED', scannedAt: now, scanResult: 'too large for the scanner' }
          : { scanStatus: 'CLEAN', scannedAt: now, scanResult: null },
      });
      if (done.count === 0) return;
      // The pictures of every version of this content can be made now.
      const versions = await tx.fileVersion.findMany({ where: { blobId: blob.id, previewStatus: 'PENDING' }, select: { id: true } });
      for (const version of versions) await enqueue(tx, QUEUES.filesProcess, { versionId: version.id }, { retryLimit: 2 });
      // X-20: a file whose current content is checked now counts where it is (a processor's document).
      const files = await tx.file.findMany({ where: { currentVersion: { blobId: blob.id } }, select: { id: true } });
      for (const file of files) await fileChanged(tx, SYSTEM_FILE_ACTOR, file.id);
    });
    return { verdict: answer.verdict };
  }
  const { removeInfected } = await import('./infected');
  await removeInfected(blob, answer.signature, now);
  return { verdict: 'INFECTED' };
}

/** The job `files.cleanup` (UP-2, SC-2), every hour: uploads that were never finished expire; files still waiting for the virus check are sent to it again. */
export async function cleanupUploads(
  now: Date = new Date(),
): Promise<{ expired: number; rescanned: number; waitingLong: number; emptyDocumentsRemoved: number }> {
  const done = await withScope(systemScope('files: cleanup'), (tx) =>
    tx.uploadSession.updateMany({ where: { status: 'CREATED', expiresAt: { lt: now } }, data: { status: 'EXPIRED' } }),
  );
  // Review 05, F-34: a personnel document whose file never arrived goes after a day.
  const { removeDocumentsWithoutFile } = await import('../../modules/hr/personnel.service');
  const emptyDocumentsRemoved = await withScope(systemScope('files: cleanup, documents without a file'), (tx) =>
    removeDocumentsWithoutFile(tx, now),
  );
  return { expired: done.count, ...(await sweepWaitingScans(now)), emptyDocumentsRemoved };
}

/** A file waits for its check at least this long before the hourly look asks again (its own tries come first). */
const SWEEP_AFTER_MS = 15 * 60_000;

/**
 * SC-2 (review 04, F-13): content that still waits for the virus check is sent to it again, whatever became
 * of its own tries; a second job for the same content finds nothing to do. When content has waited longer
 * than `files.scan.waitingAlertHours`, system administration is told once, on the "virus check" interface.
 */
export async function sweepWaitingScans(now: Date = new Date()): Promise<{ rescanned: number; waitingLong: number }> {
  return withScope(systemScope('files: scans that wait'), async (tx) => {
    const waiting = await tx.fileBlob.findMany({
      where: { scanStatus: 'PENDING', purgedAt: null, createdAt: { lt: new Date(now.getTime() - SWEEP_AFTER_MS) } },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    // Review 05, F-38: a file whose check job is still in the queue (waiting, retrying or running) gets no
    // second one; only one that has none left is sent again.
    for (const blob of waiting) {
      const queued = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pgboss.job
         WHERE name = ${QUEUES.filesScan} AND singleton_key = ${`scan:${blob.id}`} AND state IN ('created', 'retry', 'active')`;
      if ((queued[0]?.n ?? 0) === 0) await enqueue(tx, QUEUES.filesScan, { blobId: blob.id }, SCAN_JOB(blob.id));
    }
    const alertHours = await getSetting(tx, FILE_SETTINGS.scanWaitingAlertHours);
    const long = waiting.filter((blob) => now.getTime() - blob.createdAt.getTime() > alertHours * 3_600_000);
    const oldest = long[0];
    const connection = oldest
      ? await tx.interfaceConnection.findFirst({ where: { interfaceKey: 'virus-scan', unitId: null }, select: { id: true } })
      : null;
    if (oldest && connection) {
      await notifyOnce(tx, {
        event: 'files.scan.waiting',
        recordType: 'InterfaceConnection',
        recordId: connection.id,
        unitId: null,
        recipients: { groupHolders: { right: 'admin.system_status_view' } },
        actorUserId: null,
        params: {
          count: long.length,
          since: `${berlinDate(oldest.createdAt).split('-').reverse().join('.')} ${berlinTime(oldest.createdAt)}`,
          hours: alertHours,
        },
        // Once per outage: the file that has waited longest stands for it.
        dedupeKey: `files.scan.waiting:${oldest.id}`,
      });
    }
    return { rescanned: waiting.length, waitingLong: long.length };
  });
}

// ── The viewer (COM-17) ─────────────────────────────────────────────────────

export interface FileVersionView {
  versionNo: number;
  fileName: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedBy: string | null;
  note: string | null;
  current: boolean;
  state: FileState;
  preview: 'pending' | 'ready' | 'unsupported' | 'failed';
  previewPages: number;
  pageCount: number | null;
}

export interface FileDetail {
  id: string;
  title: string;
  kind: FileKindKey | null;
  icon: FileTile['icon'];
  unitId: string;
  unitName: string;
  tags: string[];
  version: number;
  documentType: { id: string; label: string; labelEn: string | null; validity: 'NONE' | 'OPTIONAL' | 'REQUIRED' } | null;
  /** YYYY-MM-DD. */
  validUntil: string | null;
  /** VD-1: from the day after the validity date (Berlin). */
  expired: boolean;
  /** The types this file can be given (for editing). */
  documentTypes: DocumentTypeOption[];
  /** The records the reader may see that the file is on. */
  records: Array<{ label: string; href: string | null }>;
  versions: FileVersionView[];
  /** The version shown (the current one unless asked for another). */
  shown: FileVersionView;
  may: { download: boolean; newVersion: boolean; edit: boolean; remove: boolean };
}

const previewOf = (status: string): FileVersionView['preview'] =>
  status === 'READY' ? 'ready' : status === 'UNSUPPORTED' ? 'unsupported' : status === 'FAILED' ? 'failed' : 'pending';

/**
 * Review 06, F-06: whether this person may open the file, without opening it. Deciding who may receive a
 * message about a file, or be asked to confirm it, is not an opening: nothing goes to the access log.
 */
export async function mayOpenFile(ctx: AuthContext, fileId: string): Promise<boolean> {
  if (!isUuid(fileId)) return false;
  return withScope(scopeOf(ctx), async (tx) => (await visibleLinks(tx, ctx, fileId)).length > 0);
}

/**
 * A file as the viewer shows it (FL-1): its facts, the records the reader may see, its versions, and what
 * the reader may do. `fromLinkId` names the record the viewer was opened from, for "remove from this record".
 */
export async function fileDetail(
  ctx: AuthContext,
  fileId: string,
  /** `quiet`: a check by another feature, not an opening; nothing goes to the access log (review 06, F-06). */
  options: { versionNo?: number; fromLinkId?: string; quiet?: boolean } = {},
): Promise<FileDetail> {
  if (!isUuid(fileId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const seen = await visibleLinks(tx, ctx, fileId);
    if (seen.length === 0) throw notFound();
    const liveLinks = await tx.fileLink.count({ where: { fileId, unlinkedAt: null } });
    // Review 05, F-34: the viewer of an internal or disciplinary personnel document is logged as opening it.
    for (const entry of seen.filter((item) => !options.quiet && item.link.entityType === 'PersonnelDocument')) {
      const { logPersonnelDocumentOpen } = await import('../../modules/hr/personnel.service');
      await logPersonnelDocumentOpen(tx, ctx, entry.link.entityId);
    }
    const file = await tx.file.findUniqueOrThrow({
      where: { id: fileId },
      select: {
        id: true,
        title: true,
        tags: true,
        version: true,
        unitId: true,
        uploadedById: true,
        currentVersionId: true,
        validUntil: true,
        documentTypeId: true,
        unit: { select: { name: true } },
        versions: {
          orderBy: { versionNo: 'desc' },
          select: {
            id: true,
            versionNo: true,
            originalFileName: true,
            uploadedAt: true,
            changeNote: true,
            previewStatus: true,
            previewPages: true,
            pageCount: true,
            uploadedBy: { select: { displayName: true } },
            blob: { select: { sizeBytes: true, mimeType: true, scanStatus: true } },
          },
        },
      },
    });
    // A version whose content had a virus is not shown at all.
    const versions: FileVersionView[] = file.versions
      .filter((version) => version.blob.scanStatus !== 'INFECTED')
      .map((version) => ({
        versionNo: version.versionNo,
        fileName: version.originalFileName,
        sizeBytes: Number(version.blob.sizeBytes),
        uploadedAt: version.uploadedAt.toISOString(),
        uploadedBy: version.uploadedBy?.displayName ?? null,
        note: version.changeNote,
        current: version.id === file.currentVersionId,
        state: stateOf(version.blob.scanStatus),
        preview: previewOf(version.previewStatus),
        previewPages: version.previewPages,
        pageCount: version.pageCount,
      }));
    const shown = versions.find((version) => (options.versionNo ? version.versionNo === options.versionNo : version.current));
    if (!shown) throw notFound();
    const current = file.versions.find((version) => version.id === file.currentVersionId);
    const kind = kindOfMime(current?.blob.mimeType ?? '');
    const manages = seen.some((entry) => entry.record.manage);
    // F-19: on a personnel document being the uploader gives nothing of its own (the place decides).
    const mine = file.uploadedById === ctx.principal.userId && !seen.some((entry) => entry.link.entityType === 'PersonnelDocument');
    const from = options.fromLinkId ? seen.find((entry) => entry.link.id === options.fromLinkId) : undefined;
    const download = holdsAll(ctx, DOWNLOAD, file.unitId);
    const writable = !ctx.viewAs;
    const fromLink = from ? await tx.fileLink.findUnique({ where: { id: from.link.id }, select: { linkedById: true } }) : null;
    const documentTypes = await documentTypesFor(tx, file.unitId);
    const typeRow = file.documentTypeId
      ? await tx.masterValue.findUnique({
          where: { id: file.documentTypeId },
          select: { id: true, label: true, labels: true, documentType: { select: { validityDateMode: true } } },
        })
      : null;
    const validUntil = file.validUntil ? file.validUntil.toISOString().slice(0, 10) : null;
    return {
      id: file.id,
      title: file.title,
      kind: kind?.key ?? null,
      icon: kind?.icon ?? 'document',
      unitId: file.unitId,
      unitName: file.unit.name,
      tags: file.tags,
      version: file.version,
      documentType: typeRow
        ? {
            id: typeRow.id,
            label: typeRow.label,
            labelEn: (typeRow.labels as { en?: string } | null)?.en ?? null,
            validity: typeRow.documentType?.validityDateMode ?? 'NONE',
          }
        : null,
      validUntil,
      expired: validUntil !== null && validUntil < berlinDate(ctx.now),
      documentTypes,
      records: seen.map((entry) => ({ label: entry.record.label, href: entry.record.href })),
      versions,
      shown,
      may: {
        download,
        // FL-12 with review 06, F-16 (V1): the rule `announceUpload` uses for a new version (F-02): the right
        // to add on every record the file is on, none of them hidden from the person.
        newVersion:
          writable && download && liveLinks === seen.length && seen.every((entry) => mayAdd(ctx, entry.record, entry.place) === null),
        edit: writable && (mine || manages),
        remove:
          writable &&
          Boolean(from) &&
          !from?.record.fixed &&
          (from?.record.manage === true || fromLink?.linkedById === ctx.principal.userId),
      },
    };
  });
}

/** A picture of a version (PV-1): `thumbnail` or a page number. Needs FL-1 and the check (FL-5), not the right to download. */
export async function openPicture(ctx: AuthContext, fileId: string, versionNo: number, picture: 'thumbnail' | number): Promise<Buffer> {
  if (!isUuid(fileId)) throw notFound();
  const found = await withScope(scopeOf(ctx), async (tx) => {
    if ((await visibleLinks(tx, ctx, fileId)).length === 0) throw notFound();
    const version = await tx.fileVersion.findUnique({
      where: { fileId_versionNo: { fileId, versionNo } },
      select: { id: true, unitId: true, previewStatus: true, previewPages: true, blob: { select: { scanStatus: true } } },
    });
    if (!version || version.blob.scanStatus === 'INFECTED') throw notFound();
    if (version.previewStatus !== 'READY') throw new AppError('FILE_NOT_READY', 409, 'There is no picture of this file yet.');
    if (picture !== 'thumbnail' && (picture < 1 || picture > version.previewPages)) throw notFound();
    return version;
  });
  const key = previewKey(found.unitId, found.id, picture === 'thumbnail' ? THUMBNAIL : pageName(picture));
  await assertStored(ctx, key, found.unitId);
  return fileStorage().get(key);
}

export interface FileChange {
  version: number;
  title?: string;
  tags?: string[];
  /** DT-1: another type usable in the hotel; its rules decide about the validity date. */
  documentTypeId?: string | null;
  validUntil?: string | null;
}

/** The retention category of the place a file was first put on (also when it was removed from there since). */
async function firstPlaceCategory(tx: Tx, fileId: string): Promise<string | null> {
  const first = await tx.fileLink.findFirst({
    where: { fileId },
    orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
    select: { entityType: true, purpose: true },
  });
  if (!first) return null;
  return FILE_PLACES.find((place) => place.recordType === first.entityType && place.purpose === first.purpose)?.retentionCategory ?? null;
}

/** FL-7: title and tags, by who uploaded the file or who manages a record it is on; with the version counter. */
export async function updateFile(ctx: AuthContext, fileId: string, change: FileChange): Promise<FileDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(fileId)) throw notFound();
  const title = change.title === undefined ? undefined : change.title.trim();
  if (title !== undefined && (title.length === 0 || title.length > 200))
    throw invalid('title', 'invalid', 'A title of 1 to 200 characters.');
  const tags = change.tags === undefined ? undefined : cleanTags(change.tags);
  await withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM files WHERE id = ${fileId}::uuid FOR UPDATE`;
    const seen = await visibleLinks(tx, ctx, fileId);
    if (seen.length === 0) throw notFound();
    const file = await tx.file.findUniqueOrThrow({
      where: { id: fileId },
      select: {
        title: true,
        tags: true,
        version: true,
        uploadedById: true,
        unitId: true,
        documentTypeId: true,
        validUntil: true,
        retentionCategoryKey: true,
      },
    });
    // Review 05, F-19: on a personnel document the personnel rules decide (the place's `manage`: who manages
    // the file, or the person while their own upload is not official); being the uploader is not enough.
    const personnel = seen.some((entry) => entry.link.entityType === 'PersonnelDocument');
    if ((personnel || file.uploadedById !== ctx.principal.userId) && !seen.some((entry) => entry.record.manage)) {
      throw denied('Only who uploaded the file or manages the record may change it.');
    }
    if (personnel && change.documentTypeId !== undefined && change.documentTypeId !== file.documentTypeId)
      throw denied('The type of a personnel document is changed in the personnel file.');
    if (file.version !== change.version) throw new AppError('VERSION_CONFLICT', 409, 'The file was changed meanwhile.');
    const typeId = change.documentTypeId === undefined ? file.documentTypeId : change.documentTypeId;
    const oldDay = file.validUntil ? file.validUntil.toISOString().slice(0, 10) : null;
    let day = oldDay;
    let category = file.retentionCategoryKey;
    if (typeId !== file.documentTypeId) {
      // Another type: one usable in the hotel. RT-7: the file's retention category follows its type; a type
      // that names none leaves the category of the place the file was first put on.
      const rules = typeId
        ? await usableType(tx, file.unitId, typeId, 'documentTypeId')
        : { validity: 'NONE' as const, retentionCategory: null };
      day = checkValidity(rules, change.validUntil === undefined ? oldDay : change.validUntil);
      category = rules.retentionCategory ?? (await firstPlaceCategory(tx, fileId)) ?? category;
    } else if (change.validUntil !== undefined) {
      // FL-12: the type the file has already keeps deciding about the date, also after it was deactivated.
      const rules = typeId ? await rulesOfKeptType(tx, typeId) : { validity: 'NONE' as const };
      day = checkValidity(rules, change.validUntil);
    }
    const changes = [
      ...(title !== undefined && title !== file.title ? [{ field: 'title', old: file.title, new: title }] : []),
      ...(tags !== undefined && JSON.stringify(tags) !== JSON.stringify(file.tags) ? [{ field: 'tags', old: file.tags, new: tags }] : []),
      ...(typeId !== file.documentTypeId ? [{ field: 'documentType', old: file.documentTypeId, new: typeId }] : []),
      ...(day !== oldDay ? [{ field: 'validUntil', old: oldDay, new: day }] : []),
      ...(category !== file.retentionCategoryKey ? [{ field: 'retentionCategory', old: file.retentionCategoryKey, new: category }] : []),
    ];
    if (changes.length === 0) return;
    await tx.file.update({
      where: { id: fileId },
      data: {
        ...(title !== undefined ? { title } : {}),
        ...(tags !== undefined ? { tags } : {}),
        documentTypeId: typeId,
        retentionCategoryKey: category,
        validUntil: day ? new Date(`${day}T00:00:00Z`) : null,
        version: { increment: 1 },
        updatedById: ctx.principal.userId,
      },
    });
    await writeAudit(tx, actorOf(ctx, file.unitId), {
      unitId: file.unitId,
      module: 'platform',
      entityType: 'File',
      entityId: fileId,
      action: 'UPDATE',
      changes,
    });
    if (day !== oldDay) {
      // Review 05, F-38: the current version keeps the date it has now.
      const current = await tx.file.findUniqueOrThrow({ where: { id: fileId }, select: { currentVersionId: true } });
      if (current.currentVersionId)
        await tx.fileVersion.update({
          where: { id: current.currentVersionId },
          data: { validUntil: day ? new Date(`${day}T00:00:00Z`) : null },
        });
      await planFileReminders(tx, fileId, ctx.now);
    }
  });
  return fileDetail(ctx, fileId);
}

/**
 * FL-8 (D-8): "remove from this record", by who added it there or who manages the record. Nothing is
 * deleted: the link is marked removed and the record's history keeps it; the file stays on its other records.
 */
export async function removeFromRecord(ctx: AuthContext, fileId: string, linkId: string, reason?: string | null): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(fileId) || !isUuid(linkId)) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM file_links WHERE id = ${linkId}::uuid FOR UPDATE`;
    const link = await tx.fileLink.findFirst({
      where: { id: linkId, fileId, unlinkedAt: null },
      select: {
        id: true,
        entityType: true,
        entityId: true,
        purpose: true,
        unitId: true,
        linkedById: true,
        file: { select: { title: true } },
      },
    });
    if (!link) throw notFound();
    const place = placeOf(link.entityType, link.purpose);
    const record = await place.load(tx, ctx, link.entityId);
    if (!record.manage && link.linkedById !== ctx.principal.userId)
      throw denied('Only who added the file or manages the record may remove it.');
    // K-7: what was handed in stays; the task is sent back or reopened first.
    if (record.fixed) throw new AppError('INVALID_STATE', 409, 'This file belongs to what was handed in: it cannot be removed now.');
    // X-20: the same way out as a file removed because a virus was found.
    await detachLink(
      tx,
      fileActorOf(ctx, link.unitId),
      { id: link.id, fileId, entityType: link.entityType, entityId: link.entityId, purpose: link.purpose, unitId: link.unitId },
      { reason: reason?.trim() || null, now: ctx.now, fileName: link.file.title },
    );
  });
}
