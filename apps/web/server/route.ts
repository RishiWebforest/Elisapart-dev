// The one wrapper every /api/v1 route handler goes through (docs/plans/foundation.md A1, A6).
// It gives each request an id and log context, refuses cross-origin writes, parses input with zod,
// and turns every failure into { error: { code, message, details } }. Step 1a adds auth: 'session'.
import { AppError, isAppError, logger, newId, runWithContext, type ErrorDetail } from '@elisapart/core';
import { z } from 'zod';

export type Auth = 'public';

type Params = Record<string, string | string[] | undefined>;

export interface RouteOptions<B extends z.ZodType | undefined, Q extends z.ZodType | undefined, P extends z.ZodType | undefined> {
  auth: Auth;
  body?: B;
  query?: Q;
  params?: P;
}

type Infer<S> = S extends z.ZodType ? z.infer<S> : undefined;

export interface RouteInput<B, Q, P> {
  request: Request;
  requestId: string;
  body: B;
  query: Q;
  params: P;
}

export interface RouteResult<T> {
  data: T;
  meta?: Record<string, unknown>;
  status?: number;
  headers?: HeadersInit;
}

type Handler<B, Q, P> = (input: RouteInput<B, Q, P>) => Promise<RouteResult<unknown> | Response>;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function appOrigin(request: Request): string {
  return process.env.APP_ORIGIN ?? new URL(request.url).origin;
}

function json(status: number, payload: unknown, requestId: string, headers?: HeadersInit): Response {
  const response = Response.json(payload, { status, headers });
  response.headers.set('x-request-id', requestId);
  response.headers.set('cache-control', 'no-store');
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

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, 'The request body is not valid JSON.', [
      { field: 'body', code: 'invalid_json', message: 'Not valid JSON' },
    ]);
  }
}

export function route<
  B extends z.ZodType | undefined = undefined,
  Q extends z.ZodType | undefined = undefined,
  P extends z.ZodType | undefined = undefined,
>(options: RouteOptions<B, Q, P>, handler: Handler<Infer<B>, Infer<Q>, Infer<P>>) {
  return async (request: Request, context?: { params?: Promise<Params> }): Promise<Response> => {
    const requestId = newId();
    return runWithContext({ requestId }, async () => {
      const log = logger.child({ method: request.method, path: new URL(request.url).pathname });
      try {
        if (!SAFE_METHODS.has(request.method) && request.headers.get('origin') !== appOrigin(request)) {
          throw new AppError('ORIGIN_MISMATCH', 403, 'This request did not come from the portal.');
        }
        const params = (await parse(options.params, async () => (await context?.params) ?? {}, 'params')) as Infer<P>;
        const query = (await parse(options.query, () => Object.fromEntries(new URL(request.url).searchParams), 'query')) as Infer<Q>;
        const body = (await parse(options.body, () => readJson(request), 'body')) as Infer<B>;

        const result = await handler({ request, requestId, body, query, params });
        if (result instanceof Response) {
          result.headers.set('x-request-id', requestId);
          return result;
        }
        const payload = result.meta ? { data: result.data, meta: result.meta } : { data: result.data };
        return json(result.status ?? 200, payload, requestId, result.headers);
      } catch (error) {
        if (isAppError(error)) {
          const level = error.status >= 500 ? 'error' : 'warn';
          log[level]({ code: error.code, status: error.status }, error.message);
          return json(error.status, errorBody(error.code, error.message, error.details), requestId);
        }
        log.error({ err: error }, 'unhandled error');
        return json(500, errorBody('INTERNAL_ERROR', `Something went wrong. Reference: ${requestId}`), requestId);
      }
    });
  };
}
