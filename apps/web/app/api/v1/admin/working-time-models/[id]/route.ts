// /api/v1/admin/working-time-models/:id (step 3, part 1): the values of a value of the list
// `working-time-model`: weekly hours (in minutes), workdays and the default leave. Changed with the right
// that keeps the value (central or the hotel's own).
import { setWorkingTimeModelValues, workingTimeModelValues } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({
  weeklyMinutes: z.number().int().min(60).max(3600),
  workdaysPerWeek: z.number().min(0.5).max(7),
  defaultAnnualLeaveDays: z.number().min(0).max(60),
  // Build step 5 (TIME-55): the weekly development budget in minutes; null: none.
  developmentBudgetMinutes: z.number().int().min(0).max(1200).nullable().optional(),
  version: z.number().int().min(0),
});

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await workingTimeModelValues(ctx, params.id),
}));

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await setWorkingTimeModelValues(ctx, params.id, body),
}));
