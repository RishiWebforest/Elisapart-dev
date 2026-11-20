// Request context for logs and audit: set once per request by the route wrapper (apps/web) or per job
// by the worker, read anywhere below without passing it through every call.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContext {
  requestId: string;
  userId?: string;
  unitId?: string;
  viewAsSessionId?: string;
  supportAccessGrantId?: string;
  /** A support account's running access per unit (unit id → access id). */
  supportAccessGrants?: Readonly<Record<string, string>>;
  jobId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Adds fields (e.g. userId once the session is known) to the current request's context. */
export function extendContext(fields: Partial<RequestContext>): void {
  const context = storage.getStore();
  if (context) Object.assign(context, fields);
}
