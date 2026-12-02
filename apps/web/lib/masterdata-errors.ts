// Maps API errors of the master data screens to texts of the `masterdata` group.
import type { FormErrors, Say } from './admin-errors';
import { ApiError } from './api';

const FORM: Record<string, string> = {
  VERSION_CONFLICT: 'error-conflict',
  INVALID_STATE: 'error-state',
  // AP-3 (slice 2e): another review came first.
  ALREADY_DECIDED: 'error-already-decided',
  LOCAL_NOT_ALLOWED: 'error-local-not-allowed',
  PERMISSION_DENIED: 'error-not-allowed',
  UNIT_OUT_OF_SCOPE: 'error-not-allowed',
  NOT_FOUND: 'error-not-allowed',
  VIEW_AS_READ_ONLY: 'error-read-only',
};

export function masterdataErrors(error: unknown, say: Say): FormErrors {
  if (!(error instanceof ApiError)) return { form: say('error'), fields: {} };
  // Review 06, F-07: a document type is not merged into one protected differently while documents use it.
  if (error.code === 'INVALID_STATE' && error.details[0]?.code === 'other_sensitivity')
    return { form: say('error-merge-sensitivity', { count: error.details[0]?.message ?? '' }), fields: {} };
  const form = FORM[error.code];
  if (form) return { form: say(form), fields: {} };
  const detail = error.details[0];
  const field = (detail?.field ?? '').replace(/^body\./, '').split('.')[0] || 'label';
  if (error.code === 'VALUE_NAME_TAKEN')
    return { fields: { [field]: say(detail?.code === 'local' ? 'error-name-local' : 'error-name-taken') } };
  // MD-4: the answer names the central value the hotel should use instead.
  if (error.code === 'SYNONYM_OF_CENTRAL')
    return {
      fields: {
        label: detail?.code === 'central' ? say('a-central-value-already-exists') : say('error-synonym', { name: detail?.message ?? '' }),
      },
    };
  if (error.code === 'CENTRAL_MAPPING_REQUIRED') return { fields: { centralMappingId: say('required') } };
  if (error.code === 'VALUE_HAS_MAPPINGS') return { fields: { replacedById: say('error-has-mappings', { count: detail?.code ?? '' }) } };
  if (error.code === 'VALIDATION_ERROR') {
    const fields: Record<string, string> = {};
    for (const entry of error.details) {
      const name = (entry.field ?? '').replace(/^body\./, '').split('.')[0] ?? '';
      if (!name) continue;
      fields[name] = say(entry.code === 'too_big' ? 'too-long' : entry.code === 'not_active' ? 'error-not-active' : 'required');
    }
    if (Object.keys(fields).length > 0) return { fields };
  }
  return { form: say('error'), fields: {} };
}
