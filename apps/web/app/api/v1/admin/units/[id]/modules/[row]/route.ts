// PATCH /api/v1/admin/units/:id/modules/:row: switch a module row (Off, Test, Pilot; D-1, D-3).
import { setModuleRowStage } from '@elisapart/core';
import { z } from 'zod';
import { reason, stage, unitRowParams } from '@/server/admin-schemas';
import { route } from '@/server/route';

const body = z.object({ from: stage, to: stage, reason: reason.optional() });

export const PATCH = route({ auth: 'session', params: unitRowParams, body }, async ({ ctx, params, body }) => ({
  data: await setModuleRowStage(ctx, params.id, params.row, body),
}));
