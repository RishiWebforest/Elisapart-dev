// GET /api/v1/problem-reports/settings: what the dialog needs when it opens (COM-22; RP-3).
import { problemReportSettings } from '@elisapart/core';
import { route } from '@/server/route';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await problemReportSettings(ctx) }));
