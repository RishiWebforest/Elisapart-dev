// Maps API errors of the admin screens to texts. Field errors go next to their field; the rest
// becomes one message above the form.
import { ApiError } from './api';

export interface FormErrors {
  form?: string;
  fields: Record<string, string>;
}

/** `say` looks up a key of the `units` group, e.g. `(key, values) => t(key as never, values as never)`. */
export type Say = (key: string, values?: Record<string, string>) => string;

/** "Too long" with the limit the server names ("… to have <=500 characters"), or without a number. */
function tooLong(detail: { message: string }, say: Say): string {
  const max = /<=\s*(\d+)/.exec(detail.message)?.[1];
  return max ? say('too-long', { max }) : say('too-long-plain');
}

/**
 * A field that holds something, but not something valid (a date typed as 31.02., an address that is no
 * id): the form says "not valid", not "required" (known issue of 26 Nov 2026).
 */
export const notValid = (code: string): boolean => code === 'invalid_format' || code === 'invalid_value' || code === 'custom';

export function adminErrors(error: unknown, say: Say, example = 'POT'): FormErrors {
  if (!(error instanceof ApiError)) return { form: say('error'), fields: {} };
  switch (error.code) {
    case 'UNIT_CODE_TAKEN':
      return { fields: { code: say('code-taken') } };
    case 'VERSION_CONFLICT':
      return { form: say('conflict'), fields: {} };
    case 'REASON_REQUIRED':
      return { fields: { reason: say('required') } };
    case 'PERIOD_OVERLAP':
      return { form: say('parallel-overlap'), fields: {} };
    case 'VIEW_AS_READ_ONLY':
      return { form: say('error-read-only'), fields: {} };
    case 'VIEW_AS_ENDED':
      return { form: say('error-view-ended'), fields: {} };
    case 'VALIDATION_ERROR': {
      const fields: Record<string, string> = {};
      for (const detail of error.details) {
        const field = (detail.field ?? '').replace(/^body\./, '');
        if (detail.code === 'too_big' && field) fields[field.split('.')[0] ?? field] = tooLong(detail, say);
        else if (field === 'code') fields.code = say('code-format', { example });
        else if (field === 'effectiveDate') fields.effectiveDate = say('date-past');
        else if (field.startsWith('parallelRun.plannedEndOn')) fields.plannedEndOn = say('end-before-start');
        else if (field) fields[field.split('.')[0] ?? field] = say(notValid(detail.code) ? 'not-valid' : 'required');
      }
      return Object.keys(fields).length > 0 ? { fields } : { form: say('error'), fields: {} };
    }
    default:
      return { form: say('error'), fields: {} };
  }
}

const USER_FORM_ERRORS: Record<string, string> = {
  VERSION_CONFLICT: 'conflict',
  ROLE_NOT_ALLOWED_FOR_ACCOUNT: 'error-role-kind',
  GROUP_SCOPE_NOT_ALLOWED: 'error-group-scope',
  ROLE_INACTIVE: 'error-role-inactive',
  CROSS_PROPERTY_CENTRAL_ONLY: 'error-central-only',
  SELF_GRANT_NOT_ALLOWED: 'error-self',
  PERMISSION_DENIED: 'error-not-allowed',
  UNIT_OUT_OF_SCOPE: 'error-not-allowed',
  LAST_SUPER_ADMIN: 'error-last-admin',
  INVALID_STATE: 'error-state',
  SENSITIVE_NOT_IN_ROLE: 'error-sensitive-role',
  ROLE_IN_USE: 'error-role-in-use',
  STANDARD_ROLE_LOCKED: 'error-standard-locked',
  VIEW_AS_READ_ONLY: 'error-read-only',
  VIEW_AS_ENDED: 'error-view-ended',
  VIEW_AS_TARGET_NOT_ALLOWED: 'error-view-target',
  VIEW_AS_ALREADY_ACTIVE: 'error-view-active',
};

/** The same for the user, rights and role screens; `say` looks up a key of the `users` group. */
export function userErrors(error: unknown, say: Say): FormErrors {
  if (!(error instanceof ApiError)) return { form: say('error'), fields: {} };
  if (error.code === 'INVALID_STATE' && error.details[0]?.code === 'own_account') return { form: say('error-own-account'), fields: {} };
  const form = USER_FORM_ERRORS[error.code];
  if (form) return { form: say(form), fields: {} };
  switch (error.code) {
    case 'EMAIL_TAKEN':
      return { fields: { email: say('email-taken') } };
    case 'ROLE_NAME_TAKEN':
      return { fields: { name: say('name-taken') } };
    case 'REASON_REQUIRED':
      return { fields: { reason: say('required') } };
    case 'END_DATE_REQUIRED':
      return { fields: { validTo: say('end-date-required') } };
    case 'SUPPORT_DURATION_TOO_LONG':
      return { fields: { endsAt: say('support-too-long', { hours: error.detail('endsAt') ?? '72' }) } };
    case 'RESEND_TOO_SOON':
      return { form: say('error-resend', { seconds: error.detail('retryAfter') ?? '60' }), fields: {} };
    case 'VALIDATION_ERROR': {
      const fields: Record<string, string> = {};
      for (const detail of error.details) {
        const field = (detail.field ?? '').replace(/^body\./, '').split('.')[0] ?? '';
        if (!field) continue;
        if (detail.code === 'too_big') fields[field] = tooLong(detail, say);
        else if (field === 'email') fields.email = say('email-invalid');
        else if (detail.code === 'past') fields[field] = say('date-past');
        else if (detail.code === 'before_start') fields[field] = say('end-before-start');
        else if (detail.code === 'group_only') fields.scope = say('error-group-only');
        else if (field === 'assignments') fields.units = say('choose-unit');
        else if (field === 'unitIds') fields.unitIds = say('group-choose-hotel');
        else if (field === 'areas') fields.areas = say('support-choose-area');
        else fields[field] = say(notValid(detail.code) ? 'not-valid' : 'required');
      }
      return Object.keys(fields).length > 0 ? { fields } : { form: say('error'), fields: {} };
    }
    default:
      return { form: say('error'), fields: {} };
  }
}
