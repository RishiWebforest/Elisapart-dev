// The processor register (slice 2h part 2; SA-28; PLAT-74; rules PR-1 to PR-6, decisions D-4, D-5). Every
// outside service that receives personal data, one register for the whole group: its name, kind,
// provider, purpose, which data, where it is processed, the agreement's date and the next review. Its two
// documents (the data processing agreement and the privacy information) are files on the processor, kept
// by the file service as files of Central (versions, virus check, history). Documented means both files
// and the agreement's date; otherwise "documentation missing". A service is retired, never deleted; one
// an active interface uses cannot be retired. Three core services exist from the start (hosting, e-mail
// delivery, push delivery), written at deploy.
import { isUniqueViolation } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { diffChanges, writeAudit } from '../audit/audit.service';
import { berlinDate, isCalendarDay } from '../dates';
import { AppError } from '../errors';
import { fileActorOf, type FileActor } from '../files/places';
import { isUuid } from '../lists';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';

export const PROCESSOR_RIGHT = 'admin.processors_manage';
/** The kinds of service the register knows; "other" for anything else. */
export const PROCESSOR_KINDS = [
  'hosting',
  'file-storage',
  'backup',
  'email',
  'push',
  'document-recognition',
  'ai',
  'transcription',
  'translation',
  'calendar',
  'pms',
  'error-tracking',
  'other',
] as const;
export type ProcessorKind = (typeof PROCESSOR_KINDS)[number];
/** The two documents of a service: the purposes of the file place `Processor`. */
export const PROCESSOR_DOCUMENTS = ['agreement', 'privacy'] as const;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const dateOf = (value: string | null) => (value ? new Date(`${value}T00:00:00Z`) : null);

export interface ProcessorView {
  id: string;
  name: string;
  kind: string;
  provider: string | null;
  purpose: string;
  dataCategories: string;
  location: string | null;
  agreementSignedOn: string | null;
  reviewDueOn: string | null;
  state: 'DOCUMENTED' | 'DOCUMENTATION_MISSING' | 'RETIRED';
  core: boolean;
  /** Which of the two documents are on file (PR-2: once their virus check is done). */
  documents: { agreement: boolean; privacy: boolean };
  /** Documents that are uploaded and still being checked: they count as soon as the check is done. */
  checking: ('agreement' | 'privacy')[];
  /** What "documentation missing" names (PR-2). */
  missing: ('agreement' | 'agreementDate' | 'privacy')[];
  /** Interfaces that use the service, by key. */
  usedBy: string[];
  reviewDue: boolean;
  version: number;
}

export interface ProcessorInput {
  name: string;
  kind: string;
  provider?: string | null;
  purpose: string;
  dataCategories: string;
  location?: string | null;
  agreementSignedOn?: string | null;
  reviewDueOn?: string | null;
}

type Row = Awaited<ReturnType<Tx['processor']['findUniqueOrThrow']>>;

/**
 * PR-2: which of its documents a service has on file. A document counts once its virus check is done:
 * clean, or "not checked" where no scanner runs. One still being checked does not count yet.
 */
async function documentsOf(tx: Tx, ids: string[]): Promise<Map<string, Set<string>>> {
  const links = await tx.fileLink.findMany({
    where: {
      entityType: 'Processor',
      entityId: { in: ids },
      unlinkedAt: null,
      file: { currentVersion: { blob: { scanStatus: { in: ['CLEAN', 'NOT_SCANNED'] } } } },
    },
    select: { entityId: true, purpose: true },
  });
  const map = new Map<string, Set<string>>();
  for (const link of links) map.set(link.entityId, (map.get(link.entityId) ?? new Set()).add(link.purpose));
  // A document whose check is still running: kept apart ("agreement:checking"), so the page can say so.
  const waiting = await tx.fileLink.findMany({
    where: {
      entityType: 'Processor',
      entityId: { in: ids },
      unlinkedAt: null,
      file: { currentVersion: { blob: { scanStatus: 'PENDING' } } },
    },
    select: { entityId: true, purpose: true, fileId: true },
  });
  for (const link of waiting) {
    const set = map.get(link.entityId) ?? new Set<string>();
    set.add(`${link.purpose}:checking`);
    // Review 05, F-26: a renewed document whose new version waits for its check still counts by its
    // earlier, checked version, so the interfaces that use the service stay on meanwhile.
    const earlier = await tx.fileVersion.count({
      where: { fileId: link.fileId, blob: { scanStatus: { in: ['CLEAN', 'NOT_SCANNED'] } } },
    });
    if (earlier > 0) set.add(link.purpose);
    map.set(link.entityId, set);
  }
  return map;
}

function viewOf(row: Row, documents: Set<string> | undefined, usedBy: string[], today: string): ProcessorView {
  const has = { agreement: documents?.has('agreement') ?? false, privacy: documents?.has('privacy') ?? false };
  const missing: ProcessorView['missing'] = [
    ...(has.agreement ? [] : (['agreement'] as const)),
    ...(row.agreementSignedOn ? [] : (['agreementDate'] as const)),
    ...(has.privacy ? [] : (['privacy'] as const)),
  ];
  const reviewDueOn = day(row.reviewDueOn);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    provider: row.provider,
    purpose: row.purpose,
    dataCategories: row.dataCategories,
    location: row.location,
    agreementSignedOn: day(row.agreementSignedOn),
    reviewDueOn,
    state: row.state,
    core: row.coreKey !== null,
    documents: has,
    checking: PROCESSOR_DOCUMENTS.filter((purpose) => documents?.has(`${purpose}:checking`) ?? false),
    missing: row.state === 'RETIRED' ? [] : missing,
    usedBy,
    reviewDue: row.state !== 'RETIRED' && reviewDueOn !== null && reviewDueOn <= today,
    version: row.version,
  };
}

async function one(tx: Tx, ctx: AuthContext, id: string): Promise<ProcessorView> {
  const row = await tx.processor.findUnique({ where: { id } });
  if (!row) throw notFound();
  const documents = await documentsOf(tx, [id]);
  const used = await tx.interfaceConnection.findMany({ where: { processorId: id }, select: { interfaceKey: true } });
  return viewOf(row, documents.get(id), [...new Set(used.map((entry) => entry.interfaceKey))], berlinDate(ctx.now));
}

/** SA-28: the register, core services first, then by name; retired ones last. */
export async function listProcessors(ctx: AuthContext): Promise<ProcessorView[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PROCESSOR_RIGHT, { unitId: null, access: 'read' });
    const rows = await tx.processor.findMany();
    const documents = await documentsOf(
      tx,
      rows.map((row) => row.id),
    );
    const used = await tx.interfaceConnection.findMany({
      where: { processorId: { not: null } },
      select: { processorId: true, interfaceKey: true },
    });
    const today = berlinDate(ctx.now);
    return rows
      .map((row) =>
        viewOf(
          row,
          documents.get(row.id),
          [...new Set(used.filter((entry) => entry.processorId === row.id).map((entry) => entry.interfaceKey))],
          today,
        ),
      )
      .sort(
        (a, b) =>
          Number(a.state === 'RETIRED') - Number(b.state === 'RETIRED') ||
          Number(b.core) - Number(a.core) ||
          a.name.localeCompare(b.name, 'de'),
      );
  });
}

export async function processorDetail(ctx: AuthContext, id: string): Promise<ProcessorView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PROCESSOR_RIGHT, { unitId: null, access: 'read' });
    return one(tx, ctx, id);
  });
}

function clean(input: ProcessorInput) {
  const name = input.name.trim();
  const purpose = input.purpose.trim();
  const dataCategories = input.dataCategories.trim();
  if (name.length < 1 || name.length > 120) throw invalid('name', 'length', '1 to 120 characters');
  if (!(PROCESSOR_KINDS as readonly string[]).includes(input.kind)) throw invalid('kind', 'invalid', 'A kind of service');
  if (purpose.length < 1 || purpose.length > 500) throw invalid('purpose', 'length', '1 to 500 characters');
  if (dataCategories.length < 1 || dataCategories.length > 500) throw invalid('dataCategories', 'length', '1 to 500 characters');
  for (const field of ['agreementSignedOn', 'reviewDueOn'] as const) {
    const value = input[field];
    if (value && !isCalendarDay(value)) throw invalid(field, 'invalid', 'A day');
  }
  const short = (value: string | null | undefined, field: string) => {
    const text = value?.trim() || null;
    if (text && text.length > 200) throw invalid(field, 'length', 'At most 200 characters');
    return text;
  };
  return {
    name,
    kind: input.kind,
    provider: short(input.provider, 'provider'),
    purpose,
    dataCategories,
    location: short(input.location, 'location'),
    agreementSignedOn: dateOf(input.agreementSignedOn ?? null),
    reviewDueOn: dateOf(input.reviewDueOn ?? null),
  };
}

const nameTaken = () => new AppError('DUPLICATE', 409, 'A service with this name is already in the register.');

/**
 * PR-2: documented means the agreement with its date and the privacy information are on file. Called
 * after a change of the service and by the file place when a document is added or removed. A service
 * that is no longer documented switches off the optional interfaces that send personal data to it (D-5).
 */
export async function refreshProcessorState(tx: Tx, by: FileActor, id: string): Promise<void> {
  // Review 08, F-09: the service row first, so a save of the service and the end of a document's virus check work it
  // out one after the other; the second then reads what the first committed (each alone saw the other unfinished).
  await tx.$queryRaw`SELECT 1 AS locked FROM processors WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await tx.processor.findUnique({ where: { id } });
  if (!row || row.state === 'RETIRED') return;
  const documents = (await documentsOf(tx, [id])).get(id);
  const documented = Boolean(documents?.has('agreement') && documents.has('privacy') && row.agreementSignedOn);
  const next = documented ? ('DOCUMENTED' as const) : ('DOCUMENTATION_MISSING' as const);
  if (next === row.state) return;
  await tx.processor.update({ where: { id }, data: { state: next, version: { increment: 1 }, updatedById: by.userId } });
  await writeAudit(tx, by.actor, {
    unitId: null,
    module: 'admin',
    entityType: 'Processor',
    entityId: id,
    action: 'STATUS_CHANGE',
    changes: [{ field: 'state', old: row.state, new: next }],
  });
  if (!documented) {
    // D-5 the other way round: an interface that sends personal data to it is switched off, each with its
    // own entry in the history (review 04, F-25).
    const using = await tx.interfaceConnection.findMany({
      where: { processorId: id, active: true, core: false, sendsPersonalData: true },
      select: { id: true, unitId: true, interfaceKey: true },
    });
    for (const connection of using) {
      await tx.interfaceConnection.update({
        where: { id: connection.id },
        data: { active: false, health: 'UNKNOWN', version: { increment: 1 } },
      });
      await writeAudit(tx, by.actor, {
        unitId: connection.unitId,
        module: 'admin',
        entityType: 'InterfaceConnection',
        entityId: connection.id,
        action: 'CONFIG_CHANGE',
        changes: [
          { field: 'interface', old: connection.interfaceKey, new: connection.interfaceKey },
          { field: 'active', old: true, new: false },
        ],
        reason: 'its service is no longer documented',
      });
    }
  }
}

/** PR-1: a new service under the id the page made; the same id again returns it. It starts "documentation missing". */
export async function saveProcessor(ctx: AuthContext, id: string, input: ProcessorInput): Promise<ProcessorView> {
  if (!isUuid(id)) throw notFound();
  const data = clean(input);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PROCESSOR_RIGHT, { unitId: null, access: 'write' });
    if (await tx.processor.findUnique({ where: { id }, select: { id: true } })) return one(tx, ctx, id);
    await tx.processor.create({ data: { id, ...data, createdById: ctx.principal.userId, updatedById: ctx.principal.userId } });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'Processor',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'name', old: null, new: data.name },
        { field: 'kind', old: null, new: data.kind },
        { field: 'purpose', old: null, new: data.purpose },
      ],
    });
    return one(tx, ctx, id);
  }).catch(async (error: unknown) => {
    if (!isUniqueViolation(error)) throw error;
    // Sent twice at the same moment: the second answer is the service the first one made. Otherwise the name is taken.
    const made = await withScope(scopeOf(ctx), async (tx) =>
      (await tx.processor.findUnique({ where: { id }, select: { id: true } })) ? one(tx, ctx, id) : null,
    );
    if (made) return made;
    throw nameTaken();
  });
}

/** Changes a service; `retired` retires it or brings it back (PR-4). */
export async function changeProcessor(
  ctx: AuthContext,
  id: string,
  input: Partial<ProcessorInput> & { version: number; retired?: boolean },
): Promise<ProcessorView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, PROCESSOR_RIGHT, { unitId: null, access: 'write' });
    await tx.$queryRaw`SELECT 1 AS locked FROM processors WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.processor.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.version) throw conflict();
    const data = clean({
      name: input.name ?? row.name,
      kind: input.kind ?? row.kind,
      provider: input.provider === undefined ? row.provider : input.provider,
      purpose: input.purpose ?? row.purpose,
      dataCategories: input.dataCategories ?? row.dataCategories,
      location: input.location === undefined ? row.location : input.location,
      agreementSignedOn: input.agreementSignedOn === undefined ? day(row.agreementSignedOn) : input.agreementSignedOn,
      reviewDueOn: input.reviewDueOn === undefined ? day(row.reviewDueOn) : input.reviewDueOn,
    });
    if (row.coreKey && data.kind !== row.kind) throw invalid('kind', 'core', 'The kind of a core service is fixed');
    let state = row.state;
    if (input.retired === true && row.state !== 'RETIRED') {
      // PR-4: the portal cannot run without a core service, and an active interface must not lose its service.
      const inUse = row.coreKey !== null || (await tx.interfaceConnection.count({ where: { processorId: id, active: true } })) > 0;
      if (inUse) throw new AppError('PROCESSOR_IN_USE', 409, 'An active interface uses this service; it cannot be retired.');
      state = 'RETIRED';
    } else if (input.retired === false && row.state === 'RETIRED') state = 'DOCUMENTATION_MISSING';
    const fields = (
      from: {
        name: string;
        kind: string;
        provider: string | null;
        purpose: string;
        dataCategories: string;
        location: string | null;
        agreementSignedOn: Date | null;
        reviewDueOn: Date | null;
      },
      of: string,
    ) => ({
      name: from.name,
      kind: from.kind,
      provider: from.provider,
      purpose: from.purpose,
      dataCategories: from.dataCategories,
      location: from.location,
      agreementSignedOn: day(from.agreementSignedOn),
      reviewDueOn: day(from.reviewDueOn),
      state: of,
    });
    const changes = diffChanges(fields(row, row.state), fields(data, state));
    if (changes.length > 0) {
      await tx.processor.update({ where: { id }, data: { ...data, state, version: { increment: 1 }, updatedById: ctx.principal.userId } });
      await writeAudit(tx, actorOf(ctx), {
        unitId: null,
        module: 'admin',
        entityType: 'Processor',
        entityId: id,
        action: 'UPDATE',
        changes,
      });
    }
    // The agreement's date, or coming back from retired, can change "documented".
    await refreshProcessorState(tx, fileActorOf(ctx), id);
    return one(tx, ctx, id);
  }).catch((error: unknown) => {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  });
}
