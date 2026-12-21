// Reading and changing settings (docs/plans/foundation.md X-6; area 02 Setting).
// Lookup: the unit's latest row in effect, else the central one, else the default in code.
// A change is a new row with its effective date; old rows stay as history.
import type { Tx } from '../../db/scope';
import type { Actor } from '../actor';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { newId } from '../ids';
import { SETTINGS_BY_KEY } from './catalogue';
import type { SettingDefinition } from './definition';

export function settingByKey(key: string): SettingDefinition<unknown> {
  const definition = SETTINGS_BY_KEY.get(key);
  if (!definition) throw new AppError('NOT_FOUND', 404, 'This setting does not exist.');
  return definition;
}

async function latestRow(tx: Tx, key: string, unitId: string | null, at: Date) {
  return tx.setting.findFirst({ where: { key, unitId, effectiveFrom: { lte: at } }, orderBy: { effectiveFrom: 'desc' } });
}

async function centralValue<T>(tx: Tx, definition: SettingDefinition<T>, at: Date): Promise<T> {
  const row = await latestRow(tx, definition.key, null, at);
  return row ? definition.schema.parse(row.value) : definition.default;
}

export async function getSetting<T>(tx: Tx, definition: SettingDefinition<T>, options: { unitId?: string; at?: Date } = {}): Promise<T> {
  const at = options.at ?? new Date();
  if (options.unitId && definition.overridePolicy !== 'CENTRAL_ONLY') {
    const unitRow = await latestRow(tx, definition.key, options.unitId, at);
    // value null on a unit row means "back to the central value from this date".
    if (unitRow && unitRow.value !== null) {
      const value = definition.schema.parse(unitRow.value);
      if (definition.overridePolicy !== 'UNIT_STRICTER_ONLY') return value;
      // A hotel's value that may only be stricter counts while it is (step 6 part 4, decisions D-8 and 9): one the
      // central value has overtaken since gives way to it.
      const central = await centralValue(tx, definition, at);
      return definition.isStricter?.(value, central) ? value : central;
    }
  }
  return centralValue(tx, definition, at);
}

export interface SetSettingOptions {
  /** Set = the unit's own value; omitted = the central value. */
  unitId?: string;
  effectiveFrom?: Date;
  reason?: string;
}

/**
 * Stores a new value. `value: null` with a unitId restores the central value for that unit.
 * The caller has already checked the right (admin.settings_unit or admin.settings_central).
 */
export async function setSetting<T>(
  tx: Tx,
  actor: Actor,
  definition: SettingDefinition<T>,
  value: T | null,
  options: SetSettingOptions = {},
): Promise<void> {
  const unitId = options.unitId ?? null;
  const effectiveFrom = options.effectiveFrom ?? new Date();
  if (!actor.userId) throw new Error('a setting change needs an actor account');

  if (unitId && definition.overridePolicy === 'CENTRAL_ONLY') {
    throw new AppError('SETTING_POLICY_VIOLATION', 422, 'This setting has one value for all hotels.');
  }
  if (value === null && !unitId) {
    throw new AppError('VALIDATION_ERROR', 400, 'The central value cannot be empty.', [
      { field: 'value', code: 'required', message: 'Required' },
    ]);
  }
  let parsed: T | null = null;
  if (value !== null) {
    const result = definition.schema.safeParse(value);
    if (!result.success) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        'The value is not valid for this setting.',
        result.error.issues.map((issue) => ({
          field: ['value', ...issue.path.map(String)].join('.'),
          code: issue.code,
          message: issue.message,
        })),
      );
    }
    parsed = result.data;
    if (unitId && definition.overridePolicy === 'UNIT_STRICTER_ONLY') {
      const central = await centralValue(tx, definition, effectiveFrom);
      if (!definition.isStricter?.(parsed, central)) {
        throw new AppError('SETTING_POLICY_VIOLATION', 422, 'A hotel may only be stricter than the central value.');
      }
    }
  }

  const before = await getSetting(tx, definition, { unitId: unitId ?? undefined, at: effectiveFrom });
  const id = newId();
  await tx.setting.create({
    data: {
      id,
      key: definition.key,
      unitId,
      value: parsed === null ? undefined : (parsed as object),
      effectiveFrom,
      reason: options.reason ?? null,
      createdById: actor.userId,
    },
  });
  await writeAudit(tx, actor, {
    unitId,
    module: 'admin',
    entityType: 'Setting',
    entityId: id,
    action: 'CONFIG_CHANGE',
    changes: [{ field: definition.key, old: before, new: parsed }],
    reason: options.reason,
  });
}
