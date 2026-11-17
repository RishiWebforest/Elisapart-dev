// One handler per queue in QUEUES (@elisapart/core/jobs). A handler that throws is retried by
// pg-boss with the queue's retry settings. Business logic belongs in core; handlers only call it.
import { logger } from '@elisapart/core';
import { QUEUES, type QueueName } from '@elisapart/core/jobs';
import type { Job } from 'pg-boss';

type Handler = (jobs: Job<object>[]) => Promise<void>;

export const handlers: Record<QueueName, Handler> = {
  [QUEUES.systemHeartbeat]: async (jobs) => {
    logger.info({ queue: QUEUES.systemHeartbeat, jobs: jobs.length }, 'heartbeat');
  },
};
