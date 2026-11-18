// PUT /api/v1/session/active-unit: the hotel switcher. null = "All Hotels".
import { sessionOverview, setActiveUnit } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({ unitId: z.uuid().nullable() });

export const PUT = route({ auth: 'session', body }, async ({ session, ctx, body }) => {
  await setActiveUnit(session, ctx, body.unitId);
  return { data: await sessionOverview({ ...session, activeUnitId: body.unitId }, ctx) };
});
