// What a refused correction says (EMP-06, EMP-07 and the completion): the service's codes as keys of `mytime`.
import { ApiError } from '@/lib/api';

export type CorrectionErrorKey =
  | 'error-time-future'
  | 'error-time-order'
  | 'error-pause-outside'
  | 'error-time-overlap'
  | 'error-day'
  | 'error-already'
  | 'error-reason'
  | 'error-not-assigned'
  | 'error-not-found'
  | 'error-version'
  | 'error-decided'
  | 'error-generic'
  | 'error-no-connection';

const FIELD_CODES: Record<string, CorrectionErrorKey> = {
  'time.future': 'error-time-future',
  'time.order': 'error-time-order',
  'pause.outside': 'error-pause-outside',
  'time.overlap': 'error-time-overlap',
  'workDate.not_matching': 'error-day',
  'already.requested': 'error-already',
  'reason.length': 'error-reason',
};

export function correctionErrorKey(failure: unknown): CorrectionErrorKey {
  if (!(failure instanceof ApiError)) return 'error-no-connection';
  const detail = failure.details?.[0];
  const field = (detail?.field ?? '').replace(/^body\./, '');
  if (detail) {
    const key = FIELD_CODES[`${field}.${detail.code}`];
    if (key) return key;
    if (field.startsWith('reason')) return 'error-reason';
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
    default:
      return 'error-generic';
  }
}
