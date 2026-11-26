// One handler per queue in QUEUES (@elisapart/core/jobs). A handler returns a summary (counts) that
// goes into the job run log; one that throws is logged as FAILED and retried by pg-boss with the
// queue's retry settings. Business logic belongs in core; handlers only call it.
import {
  activateDueGoLives,
  cleanupAuth,
  ensureAuditPartitions,
  expireSupportAccess,
  logger,
  runFanout,
  sendDuePushes,
  sendAccountMail,
  timeoutViewAs,
  type AccountMailJob,
  type FanoutJob,
} from '@elisapart/core';
import { QUEUES, type QueueName } from '@elisapart/core/jobs';
import type { Job } from 'pg-boss';

export type Summary = Record<string, unknown>;
export type Handler = (job: Job<object>) => Promise<Summary>;

export const handlers: Record<QueueName, Handler> = {
  [QUEUES.systemHeartbeat]: async () => {
    logger.info('heartbeat');
    return {};
  },
  [QUEUES.auditPartitionMaintenance]: async () => ensureAuditPartitions(),
  [QUEUES.authCleanup]: async () => cleanupAuth(),
  [QUEUES.mailSend]: async (job) => sendAccountMail(job.data as AccountMailJob),
  [QUEUES.modulesActivateGoLive]: async () => activateDueGoLives(),
  [QUEUES.supportExpire]: async () => expireSupportAccess(),
  [QUEUES.viewAsTimeout]: async () => timeoutViewAs(),
  [QUEUES.notificationsFanout]: async (job) => ({ ...(await runFanout(job.data as FanoutJob)) }),
  [QUEUES.notificationsPush]: async (job) => ({ ...(await sendDuePushes({ userId: (job.data as { userId: string }).userId })) }),
  [QUEUES.notificationsTick]: async () => ({ ...(await sendDuePushes()) }),
};
