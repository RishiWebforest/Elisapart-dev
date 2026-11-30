// Calls to /api/v1 from the browser. Every answer is { data } or { error: { code, message, details } };
// an error becomes an ApiError the screen can map to a text.
export interface ErrorDetail {
  field?: string;
  code: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message);
  }

  /** Slice 2h (ER-2): the short reference of a failure the server kept (`E-7K2M9`), to show and to quote. */
  get reference(): string | undefined {
    return this.detail('reference');
  }

  /** The value of one detail, e.g. detail('attemptsLeft'). */
  detail(field: string): string | undefined {
    return this.details.find((d) => d.field === field)?.code;
  }
}

/**
 * The view as another person this page shows (SA-14), set by the app shell. Every call names it, so
 * the server can refuse a change from a page whose view has ended (V-11).
 */
let shownView: string | null = null;
/** The view this page shows, for calls made outside `api()` (an upload with progress). */
export const currentShownView = (): string | null => shownView;
export function setShownView(viewId: string | null): void {
  shownView = viewId;
}

/** What a list answers besides its rows: where it goes on ("more", rule LS-3) or which page it is (rule U-2). */
export interface PageMeta {
  nextCursor?: string | null;
  pagination?: { page: number; limit: number; total: number };
  [key: string]: unknown;
}
export interface Page<T> {
  data: T;
  meta: PageMeta;
}

type Options = { method?: string; body?: unknown; background?: boolean };

/** The `data` of an answer. */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  return (await apiPage<T>(path, options)).data;
}

/** The `data` and the `meta` of an answer, for lists that page or load more. */
export async function apiPage<T>(path: string, options: Options = {}): Promise<Page<T>> {
  const response = await fetch(`/api/v1${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.background ? { 'x-activity': 'background' } : {}),
      ...(shownView ? { 'x-view-as': shownView } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
  });
  if (response.status === 204) return { data: undefined as T, meta: {} };
  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    meta?: PageMeta;
    error?: { code: string; message: string; details?: ErrorDetail[] };
  } | null;
  if (!response.ok || !payload || payload.error) {
    const error = payload?.error;
    if (leavesForSignIn(error?.code, path, options)) return new Promise<Page<T>>(() => undefined);
    if (error?.code === 'VIEW_AS_ENDED' && typeof window !== 'undefined') {
      // The view is over and nothing was changed: the overview says so, as the admin's own page.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load: the whole frame changes back
      window.location.assign(`/settings/view-as${shownView ? `?ended=${shownView}` : ''}`);
      return new Promise<Page<T>>(() => undefined);
    }
    throw new ApiError(error?.code ?? 'INTERNAL_ERROR', response.status, error?.message ?? response.statusText, error?.details ?? []);
  }
  return { data: payload.data as T, meta: payload.meta ?? {} };
}

/**
 * The session locked or ended while the person was working (review 01, F-16): the lock or sign-in
 * screen opens and comes back to this page afterwards, instead of "that didn't work" on a form that
 * can't be saved. A change that was being sent is not saved; the screen says so. The call never
 * settles, because the page is leaving. Sign-in's own calls and background polls are left alone.
 */
function leavesForSignIn(
  code: string | undefined,
  path: string,
  options: { method?: string; body?: unknown; background?: boolean },
): boolean {
  if (typeof window === 'undefined' || options.background || path.startsWith('/auth/')) return false;
  if (code !== 'SESSION_LOCKED' && code !== 'UNAUTHENTICATED') return false;
  const here = `${window.location.pathname}${window.location.search}`;
  if (here.startsWith('/login') || here.startsWith('/lock')) return false;
  const changing = (options.method ?? (options.body === undefined ? 'GET' : 'POST')) !== 'GET';
  const screen = code === 'SESSION_LOCKED' ? '/lock' : '/login';
  // A full page load on purpose: the session changed, so the server decides again what this browser may see.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`${screen}?next=${encodeURIComponent(here)}${changing ? '&unsaved=1' : ''}`);
  return true;
}

/** Errors the browser's passkey dialog raises when the person cancels or the device can't do it. */
export const isPasskeyCancel = (error: unknown) =>
  error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError');
