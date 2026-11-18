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

  /** The value of one detail, e.g. detail('attemptsLeft'). */
  detail(field: string): string | undefined {
    return this.details.find((d) => d.field === field)?.code;
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; background?: boolean } = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.background ? { 'x-activity': 'background' } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
  });
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    error?: { code: string; message: string; details?: ErrorDetail[] };
  } | null;
  if (!response.ok || !payload || payload.error) {
    const error = payload?.error;
    throw new ApiError(error?.code ?? 'INTERNAL_ERROR', response.status, error?.message ?? response.statusText, error?.details ?? []);
  }
  return payload.data as T;
}

/** Errors the browser's passkey dialog raises when the person cancels or the device can't do it. */
export const isPasskeyCancel = (error: unknown) =>
  error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError');
