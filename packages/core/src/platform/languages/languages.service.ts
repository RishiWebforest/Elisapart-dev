// Languages (slice 2g part 1; SA-23; MGMT-24, PLAT-55; rules LG-1 to LG-6, decision D-1).
// A language is a text file in the web app (`apps/web/messages/<code>.json`) and a row in `locales`.
// The row says whether it is offered (switched on), its names and its writing direction; German is the
// default and cannot be switched off (spec §19.4). A language is switched on only when its file exists:
// the web app tells the service which files it has (`shipped`), since only it can see them. The texts
// themselves are never kept in the database (managed locale resources, decision of 17 Nov 2026).
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { createHash } from 'node:crypto';
export { languageIn, textIn } from './text';

const RIGHT = 'admin.settings_central';
export const DEFAULT_LANGUAGE = 'de';
const CODE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

/** The audit entry of a language is about a central setting: the id is made from the code, so all entries of one language share it. */
export function languageEntityId(code: string): string {
  const hex = createHash('sha1').update(`locale:${code}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

export interface LanguageRow {
  code: string;
  name: string;
  nativeName: string;
  direction: 'LTR' | 'RTL';
  enabled: boolean;
  isDefault: boolean;
}

// ── The switched-on languages, for every page (cached) ────────────────────────────────────────────────

let cache: { at: number; rows: LanguageRow[] } | null = null;
/** The read under way, shared: many pages at once ask for the languages; one read answers them all. */
let loading: Promise<LanguageRow[]> | null = null;
const CACHE_MS = 30_000;

/**
 * Every language row, read as the system: who may see a page in a language is not a right. Cached 30 s
 * per process, and one read at a time (the root layout, the app frame and the texts of a page ask at the
 * same moment; each read would take a connection from the pool); a change here clears it.
 */
export async function languageRows(): Promise<LanguageRow[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  loading ??= withScope(systemScope('languages offered on every page'), (tx) =>
    tx.locale.findMany({
      select: { code: true, name: true, nativeName: true, direction: true, enabled: true, isDefault: true },
      orderBy: [{ isDefault: 'desc' }, { enabled: 'desc' }, { code: 'asc' }],
    }),
  )
    .then((rows) => {
      cache = { at: Date.now(), rows };
      return rows;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export function clearLanguageCache(): void {
  cache = null;
  loading = null;
}

// ── SA-23 ──────────────────────────────────────────────────────────────────────────────────────────

export interface Coverage {
  /** Share of the German texts the file has, 0 to 100. */
  percent: number;
  missing: number;
}

export interface LanguageView extends LanguageRow {
  /** null: the app has no text file for it yet. */
  coverage: Coverage | null;
  /** May it be switched on (its file exists) or off (not German)? */
  may: { switchOn: boolean; switchOff: boolean };
}

/** The share of German texts a file has (LG-4): a key counts when its text is not empty. */
export function coverageOf(german: Record<string, Record<string, string>>, other: Record<string, Record<string, string>>): Coverage {
  let total = 0;
  let present = 0;
  for (const [group, texts] of Object.entries(german)) {
    for (const key of Object.keys(texts)) {
      total += 1;
      if ((other[group]?.[key] ?? '').trim() !== '') present += 1;
    }
  }
  const percent = total === 0 ? 100 : Math.floor((present / total) * 10_000) / 100;
  return { percent, missing: total - present };
}

function viewOf(row: LanguageRow, coverage: Coverage | null): LanguageView {
  return {
    ...row,
    coverage,
    may: { switchOn: !row.enabled && coverage !== null, switchOff: row.enabled && !row.isDefault },
  };
}

/**
 * The list of SA-23. `shipped` is what the web app's files give: the share translated per code. The row
 * keeps the share (`ui_coverage`) for readers without the files, written here when it changed.
 */
export async function listLanguages(ctx: AuthContext, shipped: Record<string, Coverage>): Promise<LanguageView[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'read' });
    const rows = await tx.locale.findMany({ orderBy: [{ isDefault: 'desc' }, { enabled: 'desc' }, { code: 'asc' }] });
    for (const row of rows) {
      const coverage = shipped[row.code];
      const percent = coverage ? coverage.percent : 0;
      if (Number(row.uiCoverage) !== percent) await tx.locale.update({ where: { code: row.code }, data: { uiCoverage: percent } });
    }
    return rows.map((row) =>
      viewOf(
        {
          code: row.code,
          name: row.name,
          nativeName: row.nativeName,
          direction: row.direction,
          enabled: row.enabled,
          isDefault: row.isDefault,
        },
        shipped[row.code] ?? null,
      ),
    );
  });
}

export interface AddLanguageInput {
  name: string;
  nativeName: string;
  direction: 'LTR' | 'RTL';
}

function checkNames(input: { name?: string; nativeName?: string }) {
  if (input.name !== undefined && (input.name.trim() === '' || input.name.trim().length > 60))
    throw invalid('name', 'length', '1 to 60 characters');
  if (input.nativeName !== undefined && (input.nativeName.trim() === '' || input.nativeName.trim().length > 60))
    throw invalid('nativeName', 'length', '1 to 60 characters');
}

/** LG-2: a new language starts switched off. The same code again is a duplicate. */
export async function addLanguage(
  ctx: AuthContext,
  code: string,
  input: AddLanguageInput,
  shipped: Record<string, Coverage>,
): Promise<LanguageView> {
  if (!CODE.test(code)) throw invalid('code', 'format', 'Two or three lower-case letters, optionally a region');
  checkNames(input);
  const view = await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'write' });
    // The code is the row's key: a second add of it waits here and finds it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`locale:${code}`}))`;
    if (await tx.locale.findUnique({ where: { code } })) throw new AppError('DUPLICATE', 409, 'This language is already in the list.');
    const row = await tx.locale.create({
      data: {
        code,
        name: input.name.trim(),
        nativeName: input.nativeName.trim(),
        direction: input.direction,
        enabled: false,
        isDefault: false,
        fallbackCode: DEFAULT_LANGUAGE,
        uiCoverage: shipped[code]?.percent ?? 0,
      },
    });
    await auditLanguage(tx, ctx, code, 'CREATE', [
      { field: 'name', old: null, new: row.name },
      { field: 'direction', old: null, new: row.direction },
    ]);
    return viewOf(
      { code, name: row.name, nativeName: row.nativeName, direction: row.direction, enabled: false, isDefault: false },
      shipped[code] ?? null,
    );
  });
  clearLanguageCache();
  return view;
}

export interface ChangeLanguageInput {
  enabled?: boolean;
  name?: string;
  nativeName?: string;
  direction?: 'LTR' | 'RTL';
}

/** LG-3: switched on only with its file; German stays on. Names and direction can change. */
export async function changeLanguage(
  ctx: AuthContext,
  code: string,
  input: ChangeLanguageInput,
  shipped: Record<string, Coverage>,
): Promise<LanguageView> {
  checkNames(input);
  const view = await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: null, access: 'write' });
    const [row] = await tx.$queryRaw<{ code: string }[]>`SELECT code FROM locales WHERE code = ${code} FOR UPDATE`;
    if (!row) throw new AppError('NOT_FOUND', 404, 'This language does not exist.');
    const before = await tx.locale.findUniqueOrThrow({ where: { code } });
    if (input.enabled === true && !before.enabled && !shipped[code])
      throw new AppError(
        'LANGUAGE_NOT_READY',
        409,
        'This language has no texts yet; it can be switched on once they are part of the portal.',
      );
    if (input.enabled === false && before.isDefault)
      throw new AppError('INVALID_STATE', 409, 'The default language cannot be switched off.');
    const data = {
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.nativeName !== undefined ? { nativeName: input.nativeName.trim() } : {}),
      ...(input.direction !== undefined ? { direction: input.direction } : {}),
    };
    const after = await tx.locale.update({ where: { code }, data });
    const changes = (Object.keys(data) as (keyof typeof data)[])
      .filter((field) => before[field] !== after[field])
      .map((field) => ({ field, old: before[field], new: after[field] }));
    if (changes.length > 0) await auditLanguage(tx, ctx, code, 'CONFIG_CHANGE', changes);
    return viewOf(
      {
        code,
        name: after.name,
        nativeName: after.nativeName,
        direction: after.direction,
        enabled: after.enabled,
        isDefault: after.isDefault,
      },
      shipped[code] ?? null,
    );
  });
  clearLanguageCache();
  return view;
}

async function auditLanguage(
  tx: Tx,
  ctx: AuthContext,
  code: string,
  action: 'CREATE' | 'CONFIG_CHANGE',
  changes: { field: string; old: unknown; new: unknown }[],
) {
  await writeAudit(tx, actorOf(ctx), {
    unitId: null,
    module: 'admin',
    entityType: 'Setting',
    entityId: languageEntityId(code),
    action,
    // The language first, so the audit search says which one; then what changed.
    changes: [{ field: 'locale', old: action === 'CREATE' ? null : code, new: code }, ...changes],
  });
}
