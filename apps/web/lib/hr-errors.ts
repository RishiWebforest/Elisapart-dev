// Maps API errors of the employee screens to texts of the `employees` group. Field errors go next to
// their field; the rest becomes one message above the form.
import { notValid, type FormErrors, type Say } from './admin-errors';
import { ApiError } from './api';

const FORM: Record<string, string> = {
  DEPARTMENT_NOT_IN_HOTEL: 'error-department',
  PERIOD_OVERLAP: 'error-overlap',
  ACCOUNT_ALREADY_LINKED: 'error-linked',
  ACCOUNT_NOT_INTERNAL: 'error-not-internal',
  ACCOUNT_NOT_ACTIVE: 'error-not-active',
  DEPARTMENT_IN_USE: 'error-in-use',
  PERMISSION_DENIED: 'error-not-allowed',
  UNIT_OUT_OF_SCOPE: 'error-not-allowed',
  NOT_FOUND: 'error-not-allowed',
  RECORD_OUT_OF_SCOPE: 'error-out-of-area',
  CHECKLIST_INCOMPLETE: 'error-checklist',
};

const DETAIL: Record<string, string> = {
  before_entry: 'error-before-entry',
  before_start: 'error-before-start',
  after_exit: 'error-after-exit',
  after_assignment: 'error-after-assignment',
  first_from_entry: 'error-first-from-entry',
  no_values: 'error-no-values',
  not_personnel: 'error-not-personnel',
  // Review 05 F-09, review 06 F-01: nobody names themselves substitute or makes themselves head.
  self_named: 'error-self-named',
};

/** Step 3: reasons whose text depends on the field. */
const FIELD_DETAIL: Record<string, string> = {
  'reason:required': 'error-reason',
  'iban:invalid': 'error-iban',
  'bic:invalid': 'error-bic',
  'effectiveFrom:past': 'error-not-past',
  'effectiveFrom:today': 'error-not-past',
  // Review 06, F-15: extending a representation.
  'endsAt:too_long': 'error-too-long-period',
  'endsAt:before_current': 'error-before-current',
};

/** `say` looks up a key of the `employees` group, `shared` one of the `users` group (texts every form shares). */
export function hrErrors(error: unknown, say: Say, shared: Say): FormErrors {
  if (!(error instanceof ApiError)) return { form: shared('error'), fields: {} };
  const form = FORM[error.code];
  if (form) return { form: say(form), fields: {} };
  switch (error.code) {
    case 'EMPLOYEE_NUMBER_TAKEN':
      return { fields: { employeeNumber: say('error-number-taken') } };
    case 'DEPARTMENT_CODE_TAKEN':
      return { fields: { code: say('error-code-taken') } };
    case 'VERSION_CONFLICT':
      return { form: shared('conflict'), fields: {} };
    case 'INVALID_STATE':
      return { form: shared('error-state'), fields: {} };
    case 'VIEW_AS_READ_ONLY':
      return { form: shared('error-read-only'), fields: {} };
    case 'VALIDATION_ERROR': {
      const fields: Record<string, string> = {};
      for (const detail of error.details) {
        const field = (detail.field ?? '').replace(/^body\./, '').split('.')[0] ?? '';
        if (!field) continue;
        // Any refusal of an IBAN (too short as well as a wrong checksum) reads the same.
        if (field === 'iban' && detail.code !== 'required') {
          fields.iban = say('error-iban');
          continue;
        }
        const own = FIELD_DETAIL[`${field}:${detail.code}`] ?? DETAIL[detail.code];
        if (own) fields[field] = say(own);
        else if (detail.code === 'too_big') fields[field] = shared('too-long-plain');
        else if (field === 'email') fields.email = shared('email-invalid');
        else if (field === 'code') fields.code = say('error-code-format');
        else fields[field] = shared(notValid(detail.code) ? 'not-valid' : 'required');
      }
      return Object.keys(fields).length > 0 ? { fields } : { form: shared('error'), fields: {} };
    }
    default:
      return { form: shared('error'), fields: {} };
  }
}
