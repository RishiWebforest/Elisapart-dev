// Saved views on a list page (slice 2f, COM-19; SV-4, SV-6). The address wins: a list opened with its own
// filters shows them. Without any, the view the list opens with (the person's start view, else their
// role's default, else the hotel's) fills them in; `view=<id>` names the view shown, `view=none` the
// list's own settings. Columns travel as `columns=department,-function,…` (order, "-" = hidden).
import { viewForList, VIEW_LISTS, type SavedViewView, type ViewListKey, type AuthContext } from '@elisapart/core';

const LIST_PARAMS = [
  'tab',
  'scope',
  'status',
  'departmentId',
  'showDeactivated',
  'filter',
  'roleId',
  'unitId',
  'q',
  'sort',
  'page',
  'limit',
  'columns',
];

export interface PageView {
  /** A parameter of the address, or of the view the list opens with. */
  one: (name: string) => string | undefined;
  /** The view shown (for the "View" button); null: the list's own settings. */
  view: Pick<SavedViewView, 'id' | 'name' | 'kind'> | null;
  /** The columns in order, shown or hidden; null: the list's own. */
  columns: { key: string; shown: boolean }[] | null;
}

/** `department,-function,status,hotels` → columns, if it names every column of the list once. */
export function parseColumns(value: string | undefined, known: readonly string[]): PageView['columns'] {
  if (!value) return null;
  const columns = value.split(',').map((part) => ({ key: part.replace(/^-/, ''), shown: !part.startsWith('-') }));
  const keys = columns.map((column) => column.key);
  if (keys.length !== known.length || new Set(keys).size !== keys.length || keys.some((key) => !known.includes(key))) return null;
  return columns;
}

export const columnsParam = (columns: { key: string; shown: boolean }[]) =>
  columns.map((column) => `${column.shown ? '' : '-'}${column.key}`).join(',');

export async function pageView(
  ctx: AuthContext,
  listKey: ViewListKey,
  raw: Record<string, string | string[] | undefined>,
  activeUnitId: string | null,
): Promise<PageView> {
  const address = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const asked = address('view');
  const hasParams = LIST_PARAMS.some((name) => address(name) !== undefined);
  let view: SavedViewView | null = null;
  if (asked !== 'none' && (asked || !hasParams)) view = await viewForList(ctx, listKey, asked ?? null, activeUnitId).catch(() => null);
  const fromView = (name: string): string | undefined => {
    if (!view || hasParams) return undefined;
    if (name === 'sort') return view.settings.sort ?? undefined;
    if (name === 'limit') return view.settings.limit ? String(view.settings.limit) : undefined;
    return view.settings.filters[name];
  };
  const known = VIEW_LISTS[listKey].columns as readonly string[];
  const columns = address('columns') !== undefined ? parseColumns(address('columns'), known) : (view?.settings.columns ?? null);
  return {
    one: (name) => address(name) ?? fromView(name),
    view: view ? { id: view.id, name: view.name, kind: view.kind } : null,
    columns,
  };
}
