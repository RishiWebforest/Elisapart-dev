// GET /api/v1/health: for the uptime check and the load balancer. No sign-in, no data.
import { checkDatabase } from '@elisapart/core';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const database = await checkDatabase();
  return Response.json(
    { data: { status: database ? 'ok' : 'degraded', database: database ? 'ok' : 'unreachable' } },
    { status: database ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  );
}
