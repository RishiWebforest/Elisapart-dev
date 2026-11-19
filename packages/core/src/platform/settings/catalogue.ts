// Settings registered in build step 1 (docs/plans/foundation.md B7). Each module adds its own list
// here when it is built. Sessions and accounts belong to no hotel, so these are central values.
import { z } from 'zod';
import { defineSetting, type SettingDefinition } from './definition';

const minutes = (max: number) => z.number().int().min(1).max(max);

export const AUTH_SETTINGS = {
  sessionLockAfterMinutes: defineSetting({
    key: 'auth.session.lockAfterMinutes',
    schema: minutes(240),
    default: 15,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.1, p. 5',
  }),
  sessionAbsoluteLifetimeDays: defineSetting({
    key: 'auth.session.absoluteLifetimeDays',
    schema: z.number().int().min(1).max(365),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed (area 01)',
  }),
  loginMaxFailedAttempts: defineSetting({
    key: 'auth.login.maxFailedAttempts',
    schema: z.number().int().min(3).max(20),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; COM-01 design text',
  }),
  loginTempLockMinutes: defineSetting({
    key: 'auth.login.tempLockMinutes',
    schema: minutes(1440),
    default: 15,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; COM-01 design text',
  }),
  unlockMaxFailedAttempts: defineSetting({
    key: 'auth.unlock.maxFailedAttempts',
    schema: z.number().int().min(1).max(10),
    default: 3,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-03 design text; foundation plan decision 13',
  }),
  passwordMinLength: defineSetting({
    key: 'auth.password.minLength',
    schema: z.number().int().min(8).max(128),
    default: 12,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; matches the design',
  }),
  passwordResetValidityMinutes: defineSetting({
    key: 'auth.token.passwordResetValidityMinutes',
    schema: minutes(1440),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; matches the design',
  }),
  invitationValidityDays: defineSetting({
    key: 'auth.token.invitationValidityDays',
    schema: z.number().int().min(1).max(60),
    default: 7,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed',
  }),
  tokenResendCooldownSeconds: defineSetting({
    key: 'auth.token.resendCooldownSeconds',
    schema: z.number().int().min(10).max(3600),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-02 design text',
  }),
  stepUpValidMinutes: defineSetting({
    key: 'auth.stepUp.validMinutes',
    schema: minutes(60),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'foundation plan decision 14',
  }),
  externalPasskeyRequired: defineSetting({
    key: 'auth.external.passkeyRequired',
    schema: z.boolean(),
    default: true,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'OQ-40',
  }),
} as const;

export const ADMIN_SETTINGS = {
  supportMaxDurationHours: defineSetting({
    key: 'support.maxDurationHours',
    schema: z.number().int().min(1).max(720),
    default: 72,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed (area 01)',
  }),
  viewAsMaxDurationMinutes: defineSetting({
    key: 'viewAs.maxDurationMinutes',
    schema: minutes(480),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed (area 01)',
  }),
  dataExportFileValidityDays: defineSetting({
    key: 'privacy.dataExport.fileValidityDays',
    schema: z.number().int().min(1).max(90),
    default: 7,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; SA-24 design text',
  }),
  restoreTestIntervalDays: defineSetting({
    key: 'system.restoreTest.intervalDays',
    schema: z.number().int().min(7).max(365),
    default: 90,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'area 02',
  }),
} as const;

/** Settings of the rights editor (SA-05). */
export const RIGHTS_SETTINGS = {
  expiredVisibleDays: defineSetting({
    key: 'admin.rights.expiredVisibleDays',
    schema: z.number().int().min(0).max(365),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'SA-05 "expired" frame: an ended additional right stays listed; foundation-1b.md row 25',
  }),
} as const;

/** Settings of the absence module that SA-03 already shows (stored now, read when the module is built). */
export const ABSENCE_SETTINGS = {
  colleagueDisplay: defineSetting({
    key: 'absence.colleagueDisplay',
    schema: z.enum(['SICK', 'ABSENT']),
    default: 'SICK' as 'SICK' | 'ABSENT',
    overridePolicy: 'UNIT_ANY',
    source: 'OQ-8 proposed default: the spec shows "sick"; a hotel may show "absent" to colleagues without a leadership role',
  }),
} as const;

/** Every registered setting by key, for `PUT /admin/settings/:key` and the settings screens. */
export const SETTINGS_BY_KEY: ReadonlyMap<string, SettingDefinition<unknown>> = new Map(
  [
    ...Object.values(AUTH_SETTINGS),
    ...Object.values(ADMIN_SETTINGS),
    ...Object.values(RIGHTS_SETTINGS),
    ...Object.values(ABSENCE_SETTINGS),
  ].map((definition) => [definition.key, definition as SettingDefinition<unknown>]),
);
