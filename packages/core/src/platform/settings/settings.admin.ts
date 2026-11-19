// Changing a setting from the admin screens (PUT /admin/settings/:key; foundation.md X-6). A unit
// value needs admin.settings_unit in that unit, a central value admin.settings_central.
import { withScope } from '../../db/scope';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { getSetting, setSetting, settingByKey } from './settings.service';

export interface SettingChange {
  /** Absent = the central value. */
  unitId?: string;
  /** null on a unit = back to the central value. */
  value: unknown;
  reason?: string;
}

export async function changeSetting(
  ctx: AuthContext,
  key: string,
  change: SettingChange,
): Promise<{ key: string; unitId: string | null; value: unknown }> {
  const definition = settingByKey(key);
  return withScope(scopeOf(ctx), async (tx) => {
    if (change.unitId) await authorize(tx, ctx, 'admin.settings_unit', { unitId: change.unitId, access: 'write', detail: true });
    else await authorize(tx, ctx, 'admin.settings_central', { unitId: null, access: 'write' });
    await setSetting(tx, actorOf(ctx), definition, change.value, {
      ...(change.unitId ? { unitId: change.unitId } : {}),
      ...(change.reason ? { reason: change.reason } : {}),
      effectiveFrom: ctx.now,
    });
    return {
      key,
      unitId: change.unitId ?? null,
      value: await getSetting(tx, definition, { ...(change.unitId ? { unitId: change.unitId } : {}), at: ctx.now }),
    };
  });
}
