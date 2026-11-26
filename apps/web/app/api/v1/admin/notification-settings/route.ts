// /api/v1/admin/notification-settings (SA-11, slice 2b, rule SA-1): the central quiet period, bundling
// and reminder templates; a change applies from a day (today or later) and keeps its history.
import { changeNotificationRules, notificationRules } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const body = z.object({
  values: z
    .object({
      quietStart: clock,
      quietEnd: clock,
      bundleIntervalMinutes: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(120), z.literal(180)]),
      bundleAnchor: clock,
      standardOffsetsDays: z.array(z.number().int().min(0).max(365)).min(1).max(6),
      taskAllDayAt: clock,
      taskOverdueHours: z.number().int().min(1).max(168),
    })
    .partial(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().max(500).nullable().optional(),
});

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await notificationRules(ctx) }));

export const PUT = route({ auth: 'session', body }, async ({ ctx, body }) => ({ data: await changeNotificationRules(ctx, body) }));
