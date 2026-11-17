// GET /api/v1/health/ready: readiness for the deploy script and the proxy: database reachable and the
// job schema installed by the migrate step. Public, no details beyond ok/not ok.
import { checkReadiness } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'public' }, async () => {
  const { database, jobs } = await checkReadiness();
  const ready = database && jobs;
  return {
    data: { status: ready ? 'ready' : 'not_ready', database: database ? 'ok' : 'unreachable', jobs: jobs ? 'ok' : 'missing' },
    status: ready ? 200 : 503,
  };
});
