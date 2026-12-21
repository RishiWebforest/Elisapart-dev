// What a refused correction says (EMP-06, EMP-07, the completion; slice 3d-2: ADM-08's change and the decision): the
// service's codes as keys of `mytime`.
import { ApiError } from '@/lib/api';

export type CorrectionErrorKey =
  | 'error-time-future'
  | 'error-time-order'
  | 'error-pause-outside'
  | 'error-time-overlap'
  | 'error-too-long'
  | 'error-nothing-changed'
  | 'error-day'
  | 'error-already'
  | 'error-reason'
  | 'error-not-assigned'
  | 'error-not-found'
  | 'error-version'
  | 'error-decided'
  | 'error-own'
  | 'error-permission'
  | 'error-cause'
  | 'error-entry-changed'
  | 'error-not-completed'
  | 'error-removed'
  | 'error-completed'
  | 'error-automatic'
  | 'error-not-automatic'
  | 'error-module'
  | 'error-generic'
  | 'error-no-connection';

const FIELD_CODES: Record<string, CorrectionErrorKey> = {
  'time.future': 'error-time-future',
  'time.order': 'error-time-order',
  'pause.outside': 'error-pause-outside',
  'time.overlap': 'error-time-overlap',
  // Review 11 F-04, F-08.
  'time.too_long': 'error-too-long',
  'changes.none': 'error-nothing-changed',
  'workDate.not_matching': 'error-day',
  'already.requested': 'error-already',
  'reason.length': 'error-reason',
  'cause.required': 'error-cause',
  'entry.changed': 'error-entry-changed',
  'not.completed': 'error-not-completed',
  // Review 11 F-27.
  removed: 'error-removed',
  'completed.already': 'error-completed',
  automatic: 'error-automatic',
  'not.automatic': 'error-not-automatic',
};

export function correctionErrorKey(failure: unknown): CorrectionErrorKey {
  if (!(failure instanceof ApiError)) return 'error-no-connection';
  const detail = failure.details?.[0];
  const field = (detail?.field ?? '').replace(/^body\./, '');
  if (detail) {
    // A state error names the field `state` and the reason as its code (`already.requested`, `entry.changed`).
    const key = FIELD_CODES[`${field}.${detail.code}`] ?? FIELD_CODES[detail.code];
    if (key) return key;
    if (field.startsWith('reason')) return 'error-reason';
    if (field.startsWith('cause')) return 'error-cause';
    if (/^(requestedValue|time|pause)/.test(field)) return 'error-time-order';
  }
  switch (failure.code) {
    case 'NOT_ASSIGNED_TO_HOTEL':
      return 'error-not-assigned';
    case 'NOT_FOUND':
      return 'error-not-found';
    case 'VERSION_CONFLICT':
      return 'error-version';
    case 'ALREADY_DECIDED':
      return 'error-decided';
    case 'OWN_REQUEST_NOT_ALLOWED':
      return 'error-own';
    case 'REASON_REQUIRED':
      return 'error-reason';
    case 'MODULE_DISABLED':
    case 'MODULE_NOT_LIVE':
      return 'error-module';
    case 'PERMISSION_DENIED':
    case 'RECORD_OUT_OF_SCOPE':
      return 'error-permission';
    default:
      return 'error-generic';
  }
}
