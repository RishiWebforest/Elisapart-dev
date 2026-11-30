// Maps API errors of the task screens to texts of the `tasks` group.
import { notValid, type FormErrors, type Say } from './admin-errors';
import { ApiError } from './api';

const FORM: Record<string, string> = {
  VERSION_CONFLICT: 'error-conflict',
  INVALID_STATE: 'error-state',
  OWN_REQUEST_NOT_ALLOWED: 'error-own-review',
  RECORD_OUT_OF_SCOPE: 'error-not-yours',
  PERMISSION_DENIED: 'error-not-allowed',
  UNIT_OUT_OF_SCOPE: 'error-not-allowed',
  NOT_FOUND: 'error-not-allowed',
  VIEW_AS_READ_ONLY: 'error-read-only',
  MODULE_NOT_LIVE: 'error-module',
  MODULE_DISABLED: 'error-module',
  // Slice 2e and review 03 F-21: every code the task screens can meet has its text.
  PROOF_REQUIRED: 'error-proof-required',
  CHECKLIST_INCOMPLETE: 'error-checklist-incomplete',
  PHOTO_REQUIRED: 'error-photo-required',
  CHECKLIST_LOCKED: 'error-state',
};

export function taskErrors(error: unknown, say: Say): FormErrors {
  if (!(error instanceof ApiError)) return { form: say('error'), fields: {} };
  const form = FORM[error.code];
  if (form) return { form: say(form), fields: {} };
  if (error.code === 'ASSIGNEE_NOT_IN_HOTEL') return { fields: { [error.details[0]?.field ?? 'assigneeUserId']: say('error-assignee') } };
  if (error.code === 'VALIDATION_ERROR') {
    const fields: Record<string, string> = {};
    for (const detail of error.details) {
      // A part of the recurrence rule answers on its own field (rule.weekdays, recurrence.monthDay).
      const path = (detail.field ?? '').replace(/^body\./, '').replace(/^(rule|recurrence)\./, '');
      const field = path.split('.')[0] ?? '';
      if (!field) continue;
      if (detail.code === 'same_as_assignee' || detail.code === 'same_as_reviewer') fields[field] = say('error-reviewer-same');
      else if (detail.code === 'no_such_time') fields[field] = say('error-no-such-time');
      else if (detail.code === 'needs_day') fields[field] = say('error-time-needs-day');
      else if (detail.code === 'not_usable') fields[field] = say('error-template-not-usable');
      else if (detail.code === 'no_occurrence') fields[field] = say('error-no-occurrence');
      // RC-6 (review 04): a series starts today or later.
      else if (detail.code === 'in_past') fields[field] = say('error-first-day-past');
      else if (detail.code === 'too_big') fields[field] = say('too-long');
      else fields[field] = say(notValid(detail.code) ? 'not-valid' : 'required');
    }
    if (Object.keys(fields).length > 0) return { fields };
  }
  return { form: say('error'), fields: {} };
}
