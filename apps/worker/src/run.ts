// Wraps a handler: sets the log context, records every run in the job run log (SA-16), rethrows
// failures so pg-boss retries them.
import { logger, newId, recordJobRun, runWithContext } from '@elisapart/core';
import type { Job } from 'pg-boss';
import type { Handler } from './handlers';

export function withRunLog(queue: string, handler: Handler) {
  return async (jobs: Job<object>[]): Promise<void> => {
    for (const job of jobs) {
      await runWithContext({ requestId: newId(), jobId: job.id }, async () => {
        const startedAt = new Date();
        try {
          const summary = await handler(job);
          await recordJobRun({ jobType: queue, jobId: job.id, startedAt, finishedAt: new Date(), status: 'SUCCEEDED', summary });
        } catch (error) {
          logger.error({ err: error, queue }, 'job failed');
          const message = error instanceof Error ? error.message : String(error);
          await recordJobRun({
            jobType: queue,
            jobId: job.id,
            startedAt,
            finishedAt: new Date(),
            status: 'FAILED',
            summary: { error: message },
          }).catch((logError: unknown) => logger.error({ err: logError, queue }, 'job run log failed'));
          throw error;
        }
      });
    }
  };
}
