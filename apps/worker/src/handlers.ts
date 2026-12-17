// One handler per queue in QUEUES (@elisapart/core/jobs). A handler returns a summary (counts) that
// goes into the job run log; one that throws is logged as FAILED and retried by pg-boss with the
// queue's retry settings. Business logic belongs in core; handlers only call it.
import {
  activateDueGoLives,
  cleanupAuth,
  ensureAuditPartitions,
  expireSupportAccess,
  logger,
  runHrTick,
  runTimeTick,
  runFanout,
  sendDueFor,
  scanBlob,
  cleanupUploads,
  runExport,
  expireExports,
  runNotificationTick,
  sendAccountMail,
  timeoutViewAs,
  runRecurringTasks,
  indexRecord,
  reindexSearch,
  archiveNotifications,
  runRetentionScan,
  validateImport,
  runImport,
  checkInterfaces,
  monitorBackups,
  expireImports,
  pruneErrors,
  pruneJobRuns,
  type IndexJob,
  type AccountMailJob,
  type FanoutJob,
} from '@elisapart/core';
import { processVersion } from '@elisapart/core/files-process';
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
  [QUEUES.notificationsPush]: async (job) => {
    const { userId } = job.data as { userId: string };
    return sendDueFor(userId);
  },
  // Every minute: reminders whose time has come, then what waited (quiet period, bundles, retries).
  [QUEUES.filesScan]: async (job) => scanBlob(job.data as { blobId: string }),
  [QUEUES.filesProcess]: async (job) => processVersion(job.data as { versionId: string }),
  [QUEUES.filesCleanup]: async () => cleanupUploads(),
  [QUEUES.exportsRun]: async (job) => runExport(job.data as { jobId: string }),
  [QUEUES.exportsExpire]: async () => expireExports(),
  // Every hour: the occurrences of recurring tasks due within the lead days (RC-2).
  [QUEUES.tasksRecurring]: async () => runRecurringTasks(),
  // A record changed: its search row again (slice 2f, SE-8); a rebuild of a kind or all.
  [QUEUES.searchIndex]: async (job) => indexRecord(job.data as IndexJob),
  [QUEUES.searchReindex]: async (job) => reindexSearch(job.data as { kind?: null }),
  // Every night: old read Info Board messages archived (AR-4).
  [QUEUES.notificationsArchive]: async () => archiveNotifications(),
  // Every Monday: the records whose retention period has ended (RT-4); nothing is deleted.
  [QUEUES.retentionScan]: async () => runRetentionScan(),
  // Slice 2g: an uploaded import file checked row by row (IM-3); its valid rows written (IM-5); old rows removed (IM-7).
  [QUEUES.importsValidate]: async (job) => validateImport(job.data as { jobId: string }),
  [QUEUES.importsExecute]: async (job) => runImport(job.data as { jobId: string; userId?: string }),
  [QUEUES.importsExpire]: async () => expireImports(),
  // Slice 2h: old error occurrences and job run rows removed nightly (ER-8).
  [QUEUES.errorsPrune]: async () => pruneErrors(),
  [QUEUES.jobRunsPrune]: async () => pruneJobRuns(),
  // Slice 2h: every minute, the interfaces whose check is due (IF-2); an outage and its end are told once.
  [QUEUES.interfacesCheck]: async () => checkInterfaces(),
  [QUEUES.backupsMonitor]: async () => monitorBackups(),
  // Build step 3, part 3 (ON-3, OF-2, OF-3): messages, deactivations after the exit.
  // RE-2, RS-1, RS-2: representations start and end at their times; return summaries are reminded.
  // Review 06, F-18: each part by itself; one that fails does not stop the others.
  [QUEUES.hrTick]: async () => runHrTick(),
  // Build step 6, part 2 (T-16, T-17, T-32): statuses that ran out, forgotten sessions closed, clock reminders.
  [QUEUES.timeTick]: async () => runTimeTick(),
  // NT-11: reminders, pushes and e-mails; each step runs whatever the others do.
  [QUEUES.notificationsTick]: async () => ({ ...(await runNotificationTick()) }),
};
