// Every expected failure is an AppError; the API turns it into { error: { code, message, details } }.
// Anything else is a 500. Codes are UPPER_SNAKE and named in docs/flows/ or the module's CLAUDE.md.
export interface ErrorDetail {
  field?: string;
  code: string;
  message: string;
}

export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: ErrorDetail[];

  constructor(code: string, status: number, message: string, details: ErrorDetail[] = []) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/**
 * A service the portal needs is not set up in this environment (no push keys, no mail service). A job
 * that meets it skips that step and says so (NT-11); it is a state of the installation, not a failure
 * of the code.
 */
export class NotSetUpError extends Error {
  override readonly name = 'NotSetUpError';
}
