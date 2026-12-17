// The one wrapper every /api/v1 route handler goes through (docs/plans/foundation.md A1, A6, B4).
// It gives each request an id and log context, refuses cross-origin writes, resolves the session,
// parses input with zod, and turns every failure into { error: { code, message, details } }.
import {
  AppError,
  authenticateSession,
  contextForSession,
  extendContext,
  captureError,
  deviceNotRegistered,
  isAppError,
  kioskContextOf,
  kioskDeviceForKey,
  logger,
  newId,
  runWithContext,
  type AuthContext,
  type ClientInfo,
  type ErrorDetail,
  type KioskContext,
  type KioskDeviceSession,
  type SessionState,
} from '@elisapart/core';
import { z } from 'zod';
import { clearKioskCookie, clearSessionCookie, KIOSK_COOKIE, kioskCookie, readCookie, SESSION_COOKIE } from './cookies';

/**
 * Who may call the route:
 * - 'public': anyone (sign-in, health).
 * - 'session': a signed-in, unlocked session with full access. The handler gets the rights context.
 * - 'session-restricted': also a session that may only set up its security (external account that
 *   needs a passkey and came in by password).
 * - 'session-any': also a locked session: the lock screen's own calls and sign-out.
 * - 'kiosk': a registered reception phone, by its key alone (build step 6, T-1; use `kioskRoute`). No session is
 *   read: a signed-in person opens no kiosk route, and the phone's key opens no other route.
 */
export type Auth = 'public' | 'session' | 'session-restricted' | 'session-any' | 'kiosk';

type Params = Record<string, string | string[] | undefined>;

export interface RouteOptions<
  A extends Auth,
  B extends z.ZodType | undefined,
  Q extends z.ZodType | undefined,
  P extends z.ZodType | undefined,
> {
  auth: A;
  body?: B;
  query?: Q;
  params?: P;
  /**
   * 'own': the route also works while the person views as someone else (SA-14), and gets their own
   * rights context: starting and ending a view. Every other write is refused during a view (V-3).
   */
  duringView?: 'own';
  /** Largest body this route reads, in bytes. Default `MAX_BODY_BYTES`. */
  maxBodyBytes?: number;
}

type Infer<S> = S extends z.ZodType ? z.infer<S> : undefined;

type AuthInput<A extends Auth> = A extends 'session'
  ? { session: SessionState; ctx: AuthContext }
  : A extends 'session-restricted' | 'session-any'
    ? { session: SessionState }
    : A extends 'kiosk'
      ? { device: KioskDeviceSession; kiosk: KioskContext }
      : object;

export type RouteInput<A extends Auth, B, Q, P> = AuthInput<A> & {
  request: Request;
  requestId: string;
  /** Where the request came from, for the security log. */
  client: ClientInfo;
  body: B;
  query: Q;
  params: P;
};

export interface RouteResult<T> {
  data: T;
  meta?: Record<string, unknown>;
  status?: number;
  /** `Set-Cookie` values. */
  cookies?: string[];
}

type Handler<A extends Auth, B, Q, P> = (input: RouteInput<A, B, Q, P>) => Promise<RouteResult<unknown> | Response>;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function appOrigin(request: Request): string {
  return process.env.APP_ORIGIN ?? new URL(request.url).origin;
}

/** The first address in X-Forwarded-For: the reverse proxy in front (Caddy) sets it. */
export function clientInfo(request: Request): ClientInfo {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return { ip: forwarded && /^[0-9a-fA-F.:]+$/.test(forwarded) ? forwarded : null, userAgent: request.headers.get('user-agent') };
}

function respond(status: number, payload: unknown, requestId: string, cookies: string[] = []): Response {
  const response = status === 204 ? new Response(null, { status }) : Response.json(payload, { status });
  response.headers.set('x-request-id', requestId);
  response.headers.set('cache-control', 'no-store');
  for (const cookie of cookies) response.headers.append('set-cookie', cookie);
  return response;
}

function errorBody(code: string, message: string, details: ErrorDetail[] = []) {
  return { error: { code, message, details } };
}

function zodDetails(error: z.ZodError, prefix: string): ErrorDetail[] {
  return error.issues.map((issue) => ({
    field: [prefix, ...issue.path.map(String)].filter(Boolean).join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

async function parse(schema: z.ZodType | undefined, value: () => Promise<unknown> | unknown, prefix: string): Promise<unknown> {
  if (!schema) return undefined;
  const result = schema.safeParse(await value());
  if (!result.success) throw new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', zodDetails(result.error, prefix));
  return result.data;
}

/**
 * X-2 (review 01, F-23): the largest JSON body a route reads. A technical limit, not a business
 * value; a route that takes more (file uploads, from build step 2) names its own with `maxBodyBytes`.
 */
const DEFAULT_BODY_BYTES = 262_144;

/** The configured limit, or the default when the value is missing, empty or not a positive number (review 02, F-09). */
export function bodyLimit(configured: string | undefined): number {
  // Whole bytes first, then the check: "0.5" is no limit at all, not a limit of nothing (review 03, F-21).
  const value = Math.floor(Number(configured));
  return configured !== undefined && configured.trim() !== '' && Number.isFinite(value) && value >= 1 ? value : DEFAULT_BODY_BYTES;
}

export const MAX_BODY_BYTES = bodyLimit(process.env.API_MAX_BODY_BYTES);

const tooLarge = (limit: number) =>
  new AppError('PAYLOAD_TOO_LARGE', 413, 'The request is too large.', [
    { field: 'body', code: String(limit), message: 'Largest size in bytes' },
  ]);

/**
 * The body as bytes, refused as soon as it passes the limit: by its announced length, else while reading.
 * Review 05, F-38: memory is taken as the bytes arrive, never the announced size up front (an upload that
 * was announced passes its size as the limit).
 */
export async function readBytes(request: Request, limit: number): Promise<Buffer> {
  const announced = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(announced) && announced > limit) throw tooLarge(limit);
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(limit);
    }
    chunks.push(value);
    size += value.byteLength;
  }
  return Buffer.concat(chunks, size);
}

/** The body as text, refused as soon as it passes the limit: by its announced length, else while reading. */
async function readText(request: Request, limit: number): Promise<string> {
  const announced = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(announced) && announced > limit) throw tooLarge(limit);
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(limit);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks));
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  const text = await readText(request, limit);
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, 'The request body is not valid JSON.', [
      { field: 'body', code: 'invalid_json', message: 'Not valid JSON' },
    ]);
  }
}

const readOnlyView = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
/**
 * V-11 (review 02, decided 20 Nov 2026): nothing pressed on a screen that shows a view ever acts. A
 * changing request whose view has just run out, or that comes from a page still showing a view that
 * has ended (the page names its view in `x-view-as`), is refused; it is not carried out with the
 * admin's own rights.
 */
const viewEnded = () => new AppError('VIEW_AS_ENDED', 409, 'The view has ended. Nothing was changed.');

/**
 * T-1: the reception phone of the request, by the key in its kiosk cookie only. An unknown, replaced or revoked key
 * answers `DEVICE_NOT_REGISTERED` (the cookie is then removed). The phone's requests run in its hotel, at this moment.
 */
async function resolveKiosk(request: Request, client: ClientInfo) {
  const key = readCookie(request, KIOSK_COOKIE());
  const now = new Date();
  const device = await kioskDeviceForKey(key, now);
  if (!device || !key) throw deviceNotRegistered();
  extendContext({ unitId: device.unitId });
  return { auth: { device, kiosk: kioskContextOf(device, now, client) }, cookies: [kioskCookie(key)] };
}

async function resolveSession(
  auth: Exclude<Auth, 'public' | 'kiosk'>,
  request: Request,
  client: ClientInfo,
  ownContext: boolean,
): Promise<{ session: SessionState; ctx?: AuthContext }> {
  const session = await authenticateSession(readCookie(request, SESSION_COOKIE()), {
    background: request.headers.get('x-activity') === 'background',
    allowLocked: auth === 'session-any',
    allowRestricted: auth !== 'session',
    client,
  });
  extendContext({ userId: session.userId });
  const write = !SAFE_METHODS.has(request.method);
  const claimedView = request.headers.get('x-view-as');
  if (auth !== 'session') {
    // The lock screen and sign-out ('session-any') keep working during a view; a person's own
    // security settings do not change while they look at someone else's portal.
    if (auth === 'session-restricted' && write && session.viewAsSessionId) throw readOnlyView();
    if (auth === 'session-restricted' && write && claimedView) throw viewEnded();
    return { session };
  }
  const ctx = await contextForSession(session, { own: ownContext });
  if (ctx.viewAs) extendContext({ viewAsSessionId: ctx.viewAs.viewAsSessionId });
  if (ctx.supportAccessGrantId) {
    extendContext({
      supportAccessGrantId: ctx.supportAccessGrantId,
      supportAccessGrants: Object.fromEntries(ctx.grants.supportGrantByUnit ?? []),
    });
  }
  // V-3: while viewing as another person nothing can be changed. `authorize` refuses writes too.
  if (ctx.viewAs && write) throw readOnlyView();
  // V-11: the session or the page still names a view, and none is running any more.
  if (write && !ownContext && (session.viewAsSessionId || claimedView)) throw viewEnded();
  return { session, ctx };
}

export function route<
  A extends Auth,
  B extends z.ZodType | undefined = undefined,
  Q extends z.ZodType | undefined = undefined,
  P extends z.ZodType | undefined = undefined,
>(options: RouteOptions<A, B, Q, P>, handler: Handler<A, Infer<B>, Infer<Q>, Infer<P>>) {
  return async (request: Request, context?: { params?: Promise<Params> }): Promise<Response> => {
    const requestId = newId();
    return runWithContext({ requestId }, async () => {
      const log = logger.child({ method: request.method, path: new URL(request.url).pathname });
      try {
        if (!SAFE_METHODS.has(request.method) && request.headers.get('origin') !== appOrigin(request)) {
          throw new AppError('ORIGIN_MISMATCH', 403, 'This request did not come from the portal.');
        }
        const client = clientInfo(request);
        let keep: string[] = [];
        let auth: object = {};
        if (options.auth === 'kiosk') ({ auth, cookies: keep } = await resolveKiosk(request, client));
        else if (options.auth !== 'public') auth = await resolveSession(options.auth, request, client, options.duringView === 'own');

        const params = (await parse(options.params, async () => (await context?.params) ?? {}, 'params')) as Infer<P>;
        const query = (await parse(options.query, () => Object.fromEntries(new URL(request.url).searchParams), 'query')) as Infer<Q>;
        const body = (await parse(options.body, () => readJson(request, options.maxBodyBytes ?? MAX_BODY_BYTES), 'body')) as Infer<B>;

        const input = { ...auth, request, requestId, client, body, query, params } as RouteInput<A, Infer<B>, Infer<Q>, Infer<P>>;
        const result = await handler(input);
        if (result instanceof Response) {
          result.headers.set('x-request-id', requestId);
          return result;
        }
        const payload = result.meta ? { data: result.data, meta: result.meta } : { data: result.data };
        return respond(result.status ?? 200, payload, requestId, [...keep, ...(result.cookies ?? [])]);
      } catch (error) {
        const path = new URL(request.url).pathname;
        if (isAppError(error)) {
          const level = error.status >= 500 ? 'error' : 'warn';
          log[level]({ code: error.code, status: error.status }, error.message);
          // "Signed out" also removes a cookie that no longer means anything; so does a phone that is no longer registered.
          const cookies =
            error.code === 'UNAUTHENTICATED' || error.code === 'UNLOCK_ATTEMPTS_EXHAUSTED'
              ? clearSessionCookie()
              : error.code === 'DEVICE_NOT_REGISTERED' && options.auth === 'kiosk'
                ? clearKioskCookie()
                : [];
          // Slice 2h (ER-1, ER-2): a failure the portal answers with 5xx is kept, and names its reference.
          const kept = error.status >= 500 ? await captureError({ source: 'API', route: path, error }) : null;
          const details = kept ? [...error.details, { field: 'reference', code: kept.reference, message: kept.reference }] : error.details;
          return respond(error.status, errorBody(error.code, error.message, details), requestId, cookies);
        }
        log.error({ err: error }, 'unhandled error');
        // Slice 2h (ER-2): the short reference a person can quote; the long request id only if the error
        // could not be kept (ER-5: keeping never makes the failure worse).
        const kept = await captureError({ source: 'API', route: path, error });
        const reference = kept?.reference ?? requestId;
        return respond(
          500,
          errorBody('INTERNAL_ERROR', `Something went wrong. Reference: ${reference}`, [
            { field: 'reference', code: reference, message: reference },
          ]),
          requestId,
        );
      }
    });
  };
}

/**
 * Build step 6 (decision 13): the routes of the reception phone. The handler gets the phone (`device`) and its
 * context (`kiosk`: the phone, its hotel, the moment), never a session.
 */
export function kioskRoute<
  B extends z.ZodType | undefined = undefined,
  Q extends z.ZodType | undefined = undefined,
  P extends z.ZodType | undefined = undefined,
>(options: Omit<RouteOptions<'kiosk', B, Q, P>, 'auth' | 'duringView'>, handler: Handler<'kiosk', Infer<B>, Infer<Q>, Infer<P>>) {
  return route<'kiosk', B, Q, P>({ ...options, auth: 'kiosk' }, handler);
}
