// SA-11 Notifications & reminders (slice 2b, rule SA-1): the central values for every hotel, changed
// by holders of `admin.settings_central` from a day (today or later). Each change is a setting row
// with its history (X-6); a hotel cannot change them in 2b. And "send me a test push".
import { withScope, type Tx } from '../../db/scope';
import { berlinDate, berlinDayStart, isCalendarDay } from '../dates';
import { AppError } from '../errors';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { NOTIFICATION_SETTINGS } from '../settings/catalogue';
import type { SettingDefinition } from '../settings/definition';
import { getSetting, setSetting } from '../settings/settings.service';
import { EVENT_TYPES, NOTIFICATION_GROUPS, type NotificationGroup } from './events';
import { notify } from './notify';

const CENTRAL = 'admin.settings_central';

/** The values SA-11 shows and changes, by the name the screen and the API use. */
const RULES = {
  quietStart: NOTIFICATION_SETTINGS.quietStart,
  quietEnd: NOTIFICATION_SETTINGS.quietEnd,
  bundleIntervalMinutes: NOTIFICATION_SETTINGS.bundleIntervalMinutes,
  bundleAnchor: NOTIFICATION_SETTINGS.bundleAnchor,
  standardOffsetsDays: NOTIFICATION_SETTINGS.standardOffsetsDays,
  taskAllDayAt: NOTIFICATION_SETTINGS.taskAllDayAt,
  taskOverdueHours: NOTIFICATION_SETTINGS.taskOverdueHours,
} as const;

export type RuleKey = keyof typeof RULES;
export type RuleValues = { [K in RuleKey]: (typeof RULES)[K]['default'] };

export interface NotificationRulesView {
  values: RuleValues;
  /** Changes that take effect later: the day and the values from then on. */
  upcoming: Array<{ from: string; values: Partial<RuleValues> }>;
  /** The latest changes, newest first. */
  history: Array<{ key: RuleKey; value: unknown; from: string; at: string; by: string; reason: string | null }>;
  /** The groups of messages nobody can switch off (frame: "Mandatory notifications"). */
  mandatory: NotificationGroup[];
  bundleChoices: number[];
}

const KEYS = Object.keys(RULES) as RuleKey[];
/** One definition, read and written without its own value type (each value is checked by its schema). */
const definition = (key: RuleKey) => RULES[key] as unknown as SettingDefinition<unknown>;
const keyOf = (settingKey: string): RuleKey | undefined => KEYS.find((key) => RULES[key].key === settingKey);

async function valuesAt(tx: Tx, at: Date): Promise<RuleValues> {
  const values: Record<string, unknown> = {};
  for (const key of KEYS) values[key] = await getSetting(tx, definition(key), { at });
  return values as RuleValues;
}

async function view(tx: Tx, ctx: AuthContext): Promise<NotificationRulesView> {
  const rows = await tx.setting.findMany({
    where: { unitId: null, key: { in: KEYS.map((key) => RULES[key].key) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 40,
    select: { key: true, value: true, effectiveFrom: true, createdAt: true, reason: true, createdBy: { select: { displayName: true } } },
  });
  const upcoming = new Map<string, Partial<RuleValues>>();
  for (const row of rows) {
    const key = keyOf(row.key);
    if (!key || row.effectiveFrom <= ctx.now) continue;
    const day = berlinDate(row.effectiveFrom);
    upcoming.set(day, { ...upcoming.get(day), [key]: row.value });
  }
  return {
    values: await valuesAt(tx, ctx.now),
    upcoming: [...upcoming.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([from, values]) => ({ from, values })),
    history: rows.flatMap((row) => {
      const key = keyOf(row.key);
      return key
        ? [
            {
              key,
              value: row.value,
              from: row.effectiveFrom.toISOString(),
              at: row.createdAt.toISOString(),
              by: row.createdBy.displayName,
              reason: row.reason,
            },
          ]
        : [];
    }),
    mandatory: (Object.keys(NOTIFICATION_GROUPS) as NotificationGroup[]).filter(
      (group) => NOTIFICATION_GROUPS[group].mandatory && EVENT_TYPES.some((event) => event.group === group && !event.toSelf),
    ),
    bundleChoices: [30, 60, 90, 120, 180],
  };
}

export async function notificationRules(ctx: AuthContext): Promise<NotificationRulesView> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'read' });
    return view(tx, ctx);
  });
}

export interface NotificationRulesChange {
  values: Partial<RuleValues>;
  /** YYYY-MM-DD, Berlin: today (at once) or a later day (from its start). */
  effectiveFrom: string;
  reason?: string | null;
}

/** SA-1: changes the central values from a day. Only values that differ from those in effect then are written. */
export async function changeNotificationRules(ctx: AuthContext, change: NotificationRulesChange): Promise<NotificationRulesView> {
  const today = berlinDate(ctx.now);
  // A real calendar day: "2027-12-32" has the right form and is no day (review 04, F-18).
  if (!isCalendarDay(change.effectiveFrom) || change.effectiveFrom < today) {
    throw new AppError('VALIDATION_ERROR', 400, 'The day must be today or later.', [
      { field: 'effectiveFrom', code: 'not_before_today', message: 'Today or later' },
    ]);
  }
  const from = change.effectiveFrom === today ? ctx.now : berlinDayStart(change.effectiveFrom);
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
    const current = await valuesAt(tx, from);
    for (const key of KEYS) {
      const value = change.values[key];
      if (value === undefined || JSON.stringify(value) === JSON.stringify(current[key])) continue;
      try {
        await setSetting(tx, actorOf(ctx), definition(key), value, {
          effectiveFrom: from,
          ...(change.reason?.trim() ? { reason: change.reason.trim() } : {}),
        });
      } catch (error) {
        // The setting names the field `value`; the screen knows it by its own name.
        if (error instanceof AppError && error.code === 'VALIDATION_ERROR') {
          throw new AppError('VALIDATION_ERROR', 400, error.message, [{ field: `values.${key}`, code: 'invalid', message: error.message }]);
        }
        throw error;
      }
    }
    return view(tx, ctx);
  });
}

/** "Send me a test push" (SA-11): a message to the admin's own Info Board and devices, as any other. */
export async function sendTestPush(ctx: AuthContext): Promise<void> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
    await notify(tx, {
      event: 'system.push.test',
      recordType: 'User',
      recordId: ctx.principal.userId,
      unitId: null,
      recipients: { users: [ctx.principal.userId] },
      actorUserId: ctx.principal.userId,
      dedupeKey: `push-test:${ctx.principal.userId}:${ctx.now.toISOString()}`,
    });
  });
}
