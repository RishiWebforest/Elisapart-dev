// A setting is a business value that an admin can change (CLAUDE.md: no business value in code).
// Its definition lives in code: type, default from the spec, and who may override it.
import type { z } from 'zod';

export type OverridePolicy =
  /** One value for the whole group; a unit cannot set its own. */
  | 'CENTRAL_ONLY'
  /** A unit may set any valid value. */
  | 'UNIT_ANY'
  /** A unit may only be stricter than the central value (isStricter decides). */
  | 'UNIT_STRICTER_ONLY';

export interface SettingDefinition<T> {
  key: string;
  schema: z.ZodType<T>;
  /** The spec's value, or the proposed default of an open question. Used while no row exists. */
  default: T;
  overridePolicy: OverridePolicy;
  /** For UNIT_STRICTER_ONLY: true when the unit value is at least as strict as the central one. */
  isStricter?: (unitValue: T, centralValue: T) => boolean;
  /** Where the default comes from (spec section, open question, design text). */
  source: string;
  /**
   * The setting has a screen of its own with its own right and rules (a retention period: `admin.retention_manage`,
   * the minimum, a day it starts). The general settings change (`changeSetting`) does not take it.
   */
  ownScreen?: string;
}

export function defineSetting<T>(definition: SettingDefinition<T>): SettingDefinition<T> {
  if (definition.overridePolicy === 'UNIT_STRICTER_ONLY' && !definition.isStricter) {
    throw new Error(`setting ${definition.key}: UNIT_STRICTER_ONLY needs isStricter`);
  }
  definition.schema.parse(definition.default);
  return definition;
}
