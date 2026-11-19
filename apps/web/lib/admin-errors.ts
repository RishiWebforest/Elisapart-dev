// Maps API errors of the admin screens to texts. Field errors go next to their field; the rest
// becomes one message above the form.
import { ApiError } from './api';

export interface FormErrors {
  form?: string;
  fields: Record<string, string>;
}

/** `say` looks up a key of the `units` group, e.g. `(key, values) => t(key as never, values as never)`. */
export type Say = (key: string, values?: Record<string, string>) => string;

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
    case 'VALIDATION_ERROR': {
      const fields: Record<string, string> = {};
      for (const detail of error.details) {
        const field = (detail.field ?? '').replace(/^body\./, '');
        if (field === 'code') fields.code = say('code-format', { example });
        else if (field === 'effectiveDate') fields.effectiveDate = say('date-past');
        else if (field.startsWith('parallelRun.plannedEndOn')) fields.plannedEndOn = say('end-before-start');
        else if (field) fields[field.split('.')[0] ?? field] = say('required');
      }
      return Object.keys(fields).length > 0 ? { fields } : { form: say('error'), fields: {} };
    }
    default:
      return { form: say('error'), fields: {} };
  }
}
