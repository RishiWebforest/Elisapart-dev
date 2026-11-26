// Background worker (architecture §1): a plain Node process next to the web app. pg-boss hands it
// jobs from PostgreSQL; schedules run in Europe/Berlin. Handlers live in src/handlers.ts.
import { logger } from '@elisapart/core';
import { JOB_TIMEZONE, SCHEDULES, workerBoss } from '@elisapart/core/jobs';
import { handlers } from './handlers';
import { withRunLog } from './run';

const log = logger.child({ component: 'worker' });
const boss = workerBoss();
boss.on('error', (error) => log.error({ err: error }, 'pg-boss error'));

// WORKER_QUEUES (optional, comma separated): work only these queues and run only their schedules. The
// browser tests start a worker for the notification queues alone, so no timed job of the real schedule
// touches their data.
const only = process.env.WORKER_QUEUES?.split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const wanted = (queue: string) => !only || only.includes(queue);

await boss.start();
for (const [queue, handler] of Object.entries(handlers)) {
  if (wanted(queue)) await boss.work(queue, { pollingIntervalSeconds: only ? 0.5 : 2 }, withRunLog(queue, handler));
}
for (const { queue, cron } of SCHEDULES) {
  if (wanted(queue)) await boss.schedule(queue, cron, {}, { tz: JOB_TIMEZONE });
}
log.info({ queues: Object.keys(handlers).filter(wanted), schedules: SCHEDULES.filter((s) => wanted(s.queue)).length }, 'worker started');

// Docker sends SIGTERM on deploy: let running jobs finish, then exit.
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'worker stopping');
    boss
      .stop()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        log.error({ err: error }, 'worker stop failed');
        process.exit(1);
      });
  });
}
