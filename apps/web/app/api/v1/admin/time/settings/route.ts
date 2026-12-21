// GET /api/v1/admin/time/settings?unitId&year (build step 6, part 4; ADM-18): the hotel's cards for who holds
// `time.settings_unit` there: its holidays of the year, the models in use, the confirmation deadline, home office.
import { hotelTimeSettings } from '@elisapart/core';
import { route } from '@/server/route';
import { settingsQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: settingsQuery }, async ({ ctx, query }) => ({
  data: await hotelTimeSettings(ctx, query.unitId, query.year),
}));
