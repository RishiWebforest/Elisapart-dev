// Templates (slice 2e part 1; SA-09; rules TP-1 to TP-6; PLAT-64). Task and checklist templates
// (decision D-2), central or a hotel's own. A central one is LOCKED (hotels use it as it is) or
// ADJUSTABLE (hotels may also copy it as their own and change the copy; the copy names its source)
// (D-3). Every change of the content is a new version; what was made from a version keeps it
// (`template_versions` never changes). Deactivated, never deleted.
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { isSameId, isUniqueViolation } from '../../db/conflicts';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { newId } from '../ids';
import { isUuid, likeText, pageRequest, pageWithin } from '../lists';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext, GrantInfo } from '../rights/engine/types';
import { TASK_TEMPLATE_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

export const TEMPLATE_KINDS = ['TASK', 'CHECKLIST'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export type TemplateUse = 'LOCKED' | 'ADJUSTABLE' | 'LOCAL';
export const ITEM_KINDS = ['CHECK', 'PASS_FAIL', 'NUMBER', 'TEXT'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

const CENTRAL = 'admin.templates_central';
const LOCAL = 'admin.templates_local';
const effective = (info: GrantInfo | undefined) => info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
export const mayCentral = (ctx: AuthContext) => effective(ctx.grants.group.get(CENTRAL));
export const mayLocal = (ctx: AuthContext, unitId: string) => effective(ctx.grants.units.get(unitId)?.get(LOCAL));
const localUnits = (ctx: AuthContext) => ctx.grants.unitIds.filter((unitId) => mayLocal(ctx, unitId));

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const denied = (message: string) => new AppError('PERMISSION_DENIED', 403, message);
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');

// ── Content (D-4, D-7) ───────────────────────────────────────────────────────

const itemSchema = z.object({
  label: z.string().trim().min(1).max(200),
  kind: z.enum(ITEM_KINDS),
  photoRequired: z.boolean().default(false),
  /** A number item's target ("target 40"); shown to who fills it in. */
  target: z.number().finite().nullable().optional(),
});
const taskContent = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  reviewRequired: z.boolean().default(false),
  proofRequired: z.boolean().default(false),
  /** Compliance work: also the standard reminders before the due day (D-8). */
  compliance: z.boolean().default(false),
});
export type ChecklistItemDef = z.infer<typeof itemSchema>;
export type TemplateContent = z.infer<typeof taskContent> & { items?: ChecklistItemDef[] };

/** TP-6: the content of a kind, checked; `VALIDATION_ERROR` with the fields otherwise. */
export async function checkContent(tx: Tx, kind: TemplateKind, raw: unknown): Promise<TemplateContent> {
  const parsed = (kind === 'CHECKLIST' ? taskContent.extend({ items: z.array(itemSchema).min(1) }) : taskContent).safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'The template is not complete.',
      parsed.error.issues.map((issue) => ({ field: `content.${issue.path.join('.')}`, code: issue.code, message: issue.message })),
    );
  }
  const content = parsed.data as TemplateContent;
  if (kind === 'CHECKLIST') {
    const max = await getSetting(tx, TASK_TEMPLATE_SETTINGS.maxItems);
    if ((content.items?.length ?? 0) > max) {
      throw new AppError('VALIDATION_ERROR', 400, `At most ${max} items.`, [
        { field: 'content.items', code: 'too_many', message: String(max) },
      ]);
    }
    content.items = content.items?.map((item) => ({ ...item, target: item.kind === 'NUMBER' ? (item.target ?? null) : null }));
  } else {
    delete content.items;
  }
  return { ...content, description: content.description?.trim() || null };
}

/** The same content always reads the same (the database keeps JSON keys in its own order). */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

// ── Reading ─────────────────────────────────────────────────────────────────

export interface TemplateRow {
  id: string;
  kind: TemplateKind;
  name: string;
  /** Who it belongs to: null = central. */
  unit: { id: string; shortName: string } | null;
  use: TemplateUse;
  /** For a hotel's copy: the central template it came from. */
  source: { id: string; name: string } | null;
  currentVersion: number;
  /** The row's change counter, sent back with a change (VERSION_CONFLICT). */
  version: number;
  active: boolean;
  updatedAt: string;
  updatedBy: string;
  /** Items of a checklist (current version). */
  items: number | null;
}

export interface TemplateList {
  templates: TemplateRow[];
  pagination: { page: number; limit: number; total: number };
  /** The hotels whose own templates the reader keeps; whether they keep central ones. */
  may: { central: boolean; localUnits: string[] };
}

const rowSelect = {
  id: true,
  kind: true,
  name: true,
  use: true,
  currentVersion: true,
  version: true,
  active: true,
  updatedAt: true,
  unit: { select: { id: true, shortName: true } },
  source: { select: { id: true, name: true } },
  updatedBy: { select: { displayName: true } },
  versions: { select: { versionNo: true, content: true }, orderBy: { versionNo: 'desc' as const }, take: 1 },
} satisfies Prisma.TemplateSelect;

type Row = Prisma.TemplateGetPayload<{ select: typeof rowSelect }>;

const rowOf = (row: Row): TemplateRow => {
  const content = row.versions[0]?.content as TemplateContent | undefined;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    unit: row.unit,
    use: row.use,
    source: row.source,
    currentVersion: row.currentVersion,
    version: row.version,
    active: row.active,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy.displayName,
    items: row.kind === 'CHECKLIST' ? (content?.items?.length ?? 0) : null,
  };
};

export interface TemplateQuery {
  kind?: TemplateKind | null;
  /** A hotel: its own and the central ones; `central`: central only. */
  unit?: string | null;
  q?: string | null;
  status?: 'active' | 'inactive' | null;
  page?: number;
  limit?: number;
}

/** SA-09: the templates the reader keeps (TP-1): central with the central right, the hotels' own with the local right. */
export async function listTemplates(ctx: AuthContext, query: TemplateQuery = {}): Promise<TemplateList> {
  const central = mayCentral(ctx);
  const units = localUnits(ctx);
  if (!central && units.length === 0) throw denied('Templates need the right to keep them.');
  const unit = query.unit?.trim() || null;
  if (unit && unit !== 'central' && (!isUuid(unit) || (!central && !units.includes(unit)))) {
    throw new AppError('VALIDATION_ERROR', 400, 'Not a hotel of yours.', [{ field: 'unit', code: 'invalid', message: 'Invalid' }]);
  }
  const owners: Prisma.TemplateWhereInput =
    unit === 'central'
      ? { unitId: null }
      : unit
        ? { OR: [{ unitId: null }, { unitId: unit }] }
        : central
          ? {}
          : { OR: [{ unitId: null }, { unitId: { in: units } }] };
  const where: Prisma.TemplateWhereInput = {
    AND: [
      owners,
      query.kind ? { kind: query.kind } : {},
      query.status === 'inactive' ? { active: false } : { active: true },
      query.q?.trim() ? { name: { contains: likeText(query.q.trim().slice(0, 100)), mode: 'insensitive' } } : {},
    ],
  };
  const { page, limit } = pageRequest(query);
  return withScope(scopeOf(ctx), async (tx) => {
    const total = await tx.template.count({ where });
    const shown = pageWithin(page, limit, total);
    const rows = await tx.template.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (shown - 1) * limit,
      take: limit,
      select: rowSelect,
    });
    return { templates: rows.map(rowOf), pagination: { page: shown, limit, total }, may: { central, localUnits: units } };
  });
}

export interface TemplateDetail extends TemplateRow {
  content: TemplateContent;
  /** The version shown (the current one unless asked for another). */
  shownVersion: number;
  versions: Array<{ versionNo: number; note: string | null; publishedAt: string; publishedBy: string }>;
  may: { edit: boolean; copy: boolean; copyTo: string[] };
}

/** Whether the reader keeps this template. */
const keeps = (ctx: AuthContext, row: { unitId: string | null }) =>
  row.unitId ? mayLocal(ctx, row.unitId) || mayCentral(ctx) : mayCentral(ctx);

/** One template with its content and versions; for who keeps it, or who may copy it. */
export async function getTemplate(ctx: AuthContext, id: string, versionNo?: number | null): Promise<TemplateDetail> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.template.findUnique({ where: { id }, select: { ...rowSelect, unitId: true } });
    if (!row) throw notFound();
    const copyTo = row.unitId === null && row.use === 'ADJUSTABLE' && row.active ? localUnits(ctx) : [];
    if (!keeps(ctx, row) && copyTo.length === 0 && !(row.unitId === null && localUnits(ctx).length > 0)) throw notFound();
    const versions = await tx.templateVersion.findMany({
      where: { templateId: id },
      orderBy: { versionNo: 'desc' },
      select: { versionNo: true, content: true, changeNote: true, publishedAt: true, publishedBy: { select: { displayName: true } } },
    });
    const shown = versions.find((version) => version.versionNo === (versionNo ?? row.currentVersion)) ?? versions[0];
    if (!shown) throw notFound();
    return {
      ...rowOf(row),
      content: shown.content as TemplateContent,
      shownVersion: shown.versionNo,
      versions: versions.map((version) => ({
        versionNo: version.versionNo,
        note: version.changeNote,
        publishedAt: version.publishedAt.toISOString(),
        publishedBy: version.publishedBy.displayName,
      })),
      may: { edit: keeps(ctx, row) && !ctx.viewAs, copy: copyTo.length > 0 && !ctx.viewAs, copyTo },
    };
  });
}

// ── Writing (TP-1 to TP-5) ──────────────────────────────────────────────────

export interface CreateTemplateInput {
  kind: TemplateKind;
  name: string;
  /** LOCKED or ADJUSTABLE for a central template; LOCAL with `unitId` for a hotel's own. */
  use: TemplateUse;
  unitId?: string | null;
  content: unknown;
  note?: string | null;
}

const duplicate = () =>
  new AppError('DUPLICATE', 409, 'A template of this kind has this name already.', [
    { field: 'name', code: 'duplicate', message: 'Duplicate' },
  ]);

async function writeVersion(
  tx: Tx,
  ctx: AuthContext,
  template: { id: string; unitId: string | null },
  versionNo: number,
  content: TemplateContent,
  note: string | null,
) {
  await tx.templateVersion.create({
    data: {
      id: newId(),
      templateId: template.id,
      unitId: template.unitId,
      versionNo,
      content: content as object,
      changeNote: note,
      publishedById: ctx.principal.userId,
    },
  });
}

/** TP-1, TP-2: a new template with its version 1, under the id the page made (the same again returns it). */
export async function createTemplate(ctx: AuthContext, id: string, input: CreateTemplateInput): Promise<TemplateDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  if (!(TEMPLATE_KINDS as readonly string[]).includes(input.kind)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Unknown kind.', [{ field: 'kind', code: 'invalid', message: 'Invalid' }]);
  }
  const unitId = input.use === 'LOCAL' ? (input.unitId ?? null) : null;
  if (input.use === 'LOCAL') {
    if (!unitId || !isUuid(unitId))
      throw new AppError('VALIDATION_ERROR', 400, 'A hotel is needed.', [{ field: 'unitId', code: 'required', message: 'Required' }]);
    if (!mayLocal(ctx, unitId) && !mayCentral(ctx)) throw denied('A hotel template needs the right to keep its templates.');
  } else if (input.use === 'LOCKED' || input.use === 'ADJUSTABLE') {
    if (!mayCentral(ctx)) throw denied('A central template needs the right to keep central templates.');
  } else {
    throw new AppError('VALIDATION_ERROR', 400, 'Unknown use.', [{ field: 'use', code: 'invalid', message: 'Invalid' }]);
  }
  const name = input.name?.trim() ?? '';
  if (!name || name.length > 120)
    throw new AppError('VALIDATION_ERROR', 400, 'A name is needed.', [{ field: 'name', code: 'required', message: 'Required' }]);
  try {
    await withScope(scopeOf(ctx), async (tx) => {
      if (await tx.template.findUnique({ where: { id }, select: { id: true } })) return;
      const content = await checkContent(tx, input.kind, input.content);
      await tx.template.create({
        data: { id, unitId, kind: input.kind, name, use: input.use, createdById: ctx.principal.userId, updatedById: ctx.principal.userId },
      });
      await writeVersion(tx, ctx, { id, unitId }, 1, content, input.note?.trim() || null);
      await writeAudit(tx, actorOf(ctx, unitId), {
        unitId,
        module: 'admin',
        entityType: 'Template',
        entityId: id,
        action: 'CREATE',
        changes: [
          { field: 'name', old: null, new: name },
          { field: 'kind', old: null, new: input.kind },
          { field: 'use', old: null, new: input.use },
        ],
      });
    });
  } catch (error) {
    // X-19: the same template sent twice at once, or an id that is another hotel's template: the read below
    // answers the template or "not found". Another unique rule of the table is the name.
    if (!isSameId(error)) {
      if (isUniqueViolation(error)) throw duplicate();
      throw error;
    }
  }
  return getTemplate(ctx, id);
}

export interface UpdateTemplateInput {
  version: number;
  name?: string;
  /** Central only: LOCKED or ADJUSTABLE. */
  use?: TemplateUse;
  content?: unknown;
  note?: string | null;
}

/** TP-4: a change; new content is a new version (with a note); the lock and the name change the template only. */
export async function updateTemplate(ctx: AuthContext, id: string, input: UpdateTemplateInput): Promise<TemplateDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  try {
    await withScope(scopeOf(ctx), async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM templates WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.template.findUnique({ where: { id } });
      if (!row) throw notFound();
      if (!keeps(ctx, row)) throw denied('Changing this template needs the right to keep it.');
      if (row.version !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'The template was changed meanwhile.');
      if (!row.active) throw new AppError('INVALID_STATE', 409, 'A deactivated template is reactivated first.');
      const changes: Array<{ field: string; old: unknown; new: unknown }> = [];
      const data: Prisma.TemplateUpdateInput = {
        version: { increment: 1 },
        updatedAt: ctx.now,
        updatedBy: { connect: { id: ctx.principal.userId } },
      };
      const name = input.name?.trim();
      if (name !== undefined && name !== row.name) {
        if (!name || name.length > 120)
          throw new AppError('VALIDATION_ERROR', 400, 'A name is needed.', [{ field: 'name', code: 'required', message: 'Required' }]);
        data.name = name;
        changes.push({ field: 'name', old: row.name, new: name });
      }
      if (input.use !== undefined && input.use !== row.use) {
        if (row.unitId !== null || (input.use !== 'LOCKED' && input.use !== 'ADJUSTABLE')) {
          throw new AppError('VALIDATION_ERROR', 400, 'Only a central template is locked or adjustable.', [
            { field: 'use', code: 'invalid', message: 'Invalid' },
          ]);
        }
        data.use = input.use;
        changes.push({ field: 'use', old: row.use, new: input.use });
      }
      if (input.content !== undefined) {
        const content = await checkContent(tx, row.kind, input.content);
        const current = await tx.templateVersion.findUniqueOrThrow({
          where: { templateId_versionNo: { templateId: id, versionNo: row.currentVersion } },
          select: { content: true },
        });
        if (canonical(current.content) !== canonical(content)) {
          const next = row.currentVersion + 1;
          await writeVersion(tx, ctx, row, next, content, input.note?.trim() || null);
          data.currentVersion = next;
          changes.push({ field: 'templateVersion', old: row.currentVersion, new: next });
        }
      }
      if (changes.length === 0) return;
      await tx.template.update({ where: { id }, data });
      await writeAudit(tx, actorOf(ctx, row.unitId), {
        unitId: row.unitId,
        module: 'admin',
        entityType: 'Template',
        entityId: id,
        action: 'UPDATE',
        changes,
        reason: input.note?.trim() || undefined,
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate();
    throw error;
  }
  return getTemplate(ctx, id);
}

/** TP-3: a hotel copies an adjustable central template as its own; the copy names its source. */
export async function copyTemplate(
  ctx: AuthContext,
  id: string,
  input: { newId: string; unitId: string; name?: string | null },
): Promise<TemplateDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.newId) || !isUuid(input.unitId)) throw notFound();
  if (!mayLocal(ctx, input.unitId)) throw denied('A hotel template needs the right to keep its templates.');
  try {
    await withScope(scopeOf(ctx), async (tx) => {
      if (await tx.template.findUnique({ where: { id: input.newId }, select: { id: true } })) return;
      const source = await tx.template.findUnique({ where: { id } });
      if (!source || source.unitId !== null || !source.active) throw notFound();
      if (source.use !== 'ADJUSTABLE')
        throw new AppError('TEMPLATE_LOCKED', 409, 'A locked template is used as it is; it cannot be copied.');
      const current = await tx.templateVersion.findUniqueOrThrow({
        where: { templateId_versionNo: { templateId: id, versionNo: source.currentVersion } },
        select: { content: true },
      });
      const name = input.name?.trim() || source.name;
      await tx.template.create({
        data: {
          id: input.newId,
          unitId: input.unitId,
          kind: source.kind,
          name,
          use: 'LOCAL',
          sourceTemplateId: id,
          createdById: ctx.principal.userId,
          updatedById: ctx.principal.userId,
        },
      });
      await writeVersion(
        tx,
        ctx,
        { id: input.newId, unitId: input.unitId },
        1,
        current.content as TemplateContent,
        `Copy of version ${source.currentVersion}`,
      );
      await writeAudit(tx, actorOf(ctx, input.unitId), {
        unitId: input.unitId,
        module: 'admin',
        entityType: 'Template',
        entityId: input.newId,
        action: 'CREATE',
        changes: [
          { field: 'name', old: null, new: name },
          { field: 'source', old: null, new: id },
        ],
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate();
    throw error;
  }
  return getTemplate(ctx, input.newId);
}

/** TP-5: deactivate or reactivate; tasks made from it stay. */
export async function setTemplateActive(
  ctx: AuthContext,
  id: string,
  input: { version: number; active: boolean },
): Promise<TemplateDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  try {
    await withScope(scopeOf(ctx), async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM templates WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.template.findUnique({ where: { id } });
      if (!row) throw notFound();
      if (!keeps(ctx, row)) throw denied('Changing this template needs the right to keep it.');
      if (row.version !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'The template was changed meanwhile.');
      if (row.active === input.active)
        throw new AppError('INVALID_STATE', 409, input.active ? 'The template is active.' : 'The template is deactivated already.');
      await tx.template.update({
        where: { id },
        data: { active: input.active, version: { increment: 1 }, updatedAt: ctx.now, updatedById: ctx.principal.userId },
      });
      await writeAudit(tx, actorOf(ctx, row.unitId), {
        unitId: row.unitId,
        module: 'admin',
        entityType: 'Template',
        entityId: id,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'active', old: row.active, new: input.active }],
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicate();
    throw error;
  }
  return getTemplate(ctx, id);
}

// ── For "New task" (part 2e-2) ──────────────────────────────────────────────

export interface UsableTemplate {
  id: string;
  kind: TemplateKind;
  name: string;
  use: TemplateUse;
  versionNo: number;
  content: TemplateContent;
}

/** TK-1: the active templates a task of this hotel can be made from: the central ones and the hotel's own. */
export async function usableTemplates(tx: Tx, unitId: string, kind?: TemplateKind | null): Promise<UsableTemplate[]> {
  const rows = await tx.template.findMany({
    where: { active: true, OR: [{ unitId: null }, { unitId }], ...(kind ? { kind } : {}) },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      kind: true,
      name: true,
      use: true,
      currentVersion: true,
      versions: { select: { versionNo: true, content: true }, orderBy: { versionNo: 'desc' }, take: 1 },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    use: row.use,
    versionNo: row.versions[0]?.versionNo ?? row.currentVersion,
    content: row.versions[0]?.content as TemplateContent,
  }));
}
