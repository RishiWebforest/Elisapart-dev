// GET /api/v1/health: liveness for the uptime check. No sign-in, no details.
import { checkDatabase } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'public' }, async () => {
  const database = await checkDatabase();
  return { data: { status: database ? 'ok' : 'degraded', database: database ? 'ok' : 'unreachable' }, status: database ? 200 : 503 };
});
