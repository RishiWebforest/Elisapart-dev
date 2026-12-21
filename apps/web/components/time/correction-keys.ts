// The `mytime` text keys of the time module's values (keys are slugs: the service's values map to them here).
export const TARGET_KEY = {
  WORK_START: 'target-work-start',
  WORK_END: 'target-work-end',
  PAUSE_START: 'target-pause-start',
  PAUSE_END: 'target-pause-end',
  ADD_PAUSE: 'target-add-pause',
  REMOVE_PAUSE: 'target-remove-pause',
  REMOVE_RECORD: 'target-remove-record',
  MISSING_RECORD: 'target-missing-record',
  RECORD: 'target-record',
} as const;

export const MARK_KEY = {
  HOME_OFFICE: 'mark-home-office',
  AUTO_CLOSED: 'mark-auto-closed',
  LATE_CLOCK_OUT: 'mark-late-clock-out',
  FORGOTTEN_PAUSE: 'mark-forgotten-pause',
  NO_SHIFT_PLANNED: 'mark-no-shift-planned',
  LATE: 'mark-late',
  OFFLINE: 'mark-offline',
} as const;

export const STATE_KEY = {
  PENDING: 'state-pending',
  APPROVED: 'state-approved',
  REJECTED: 'state-rejected',
  WITHDRAWN: 'state-withdrawn',
} as const;

export const CAUSE_KEY = { EMPLOYEE: 'cause-employee', TECHNICAL: 'cause-technical', ADMIN: 'cause-admin' } as const;

export const DECIDED_KEY = { APPROVED: 'decided-approved', REJECTED: 'decided-rejected' } as const;

/** An automatic request's title and its explanation, by its origin. */
export const AUTOMATIC_KEY = {
  SYSTEM_FORGOTTEN_PAUSE: { title: 'complete-title-pause-end', info: 'auto-info-system-forgotten-pause' },
  SYSTEM_STALE_SESSION: { title: 'complete-title-work-end', info: 'auto-info-system-stale-session' },
  SYSTEM_LATE_CLOCK_OUT: { title: 'complete-title-work-end', info: 'auto-info-system-late-clock-out' },
} as const;
