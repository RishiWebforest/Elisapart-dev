// Background jobs on pg-boss (architecture §1, decided 17 Nov 2026). Jobs live in PostgreSQL schema
// `pgboss`, so a job can be created in the same transaction as the data it belongs to.
//
// Three ways to use pg-boss here:
//   - setupJobs(ownerUrl): deploy time, as the owner. Creates or upgrades the pgboss schema (DDL the
//     app role may not run), creates every queue in QUEUES and grants the app role access.
//   - senderBoss(): web process. Only sends; no maintenance, no cron, no migration.
//   - workerBoss(): worker process. Maintenance and cron on; handlers registered in apps/worker.
import { fromPrisma, PgBoss } from 'pg-boss';
import type { Tx } from '../db/scope';

export const JOB_SCHEMA = 'pgboss';

/** Every queue the portal uses. A queue that isn't listed here doesn't exist in the database. */
export const QUEUES = {
  /** Proves the worker and its schedule run; SA-16 will read its last run. */
  systemHeartbeat: 'system.heartbeat',
  /** Account mail (reset link, invitation, password changed). Queued in the transaction that needs it. */
  mailSend: 'mail.send',
  /** Removes spent challenges and links, ends sessions past their lifetime. */
  authCleanup: 'auth.cleanup',
  /** Creates the next months' partitions of the audit logs. */
  auditPartitionMaintenance: 'audit.partition-maintenance',
  /** Approved go-lives whose date has come switch to Production (decision D-4). */
  modulesActivateGoLive: 'modules.activate-go-live',
  /** Support access whose end has come: closes the grant and signs the support account out (P-4). */
  supportExpire: 'support.expire',
  /** "View as user" sessions past their longest duration end (V-5). */
  viewAsTimeout: 'view-as.timeout',
  /** A change that tells people something: resolves who, writes the Info Board rows and deliveries (slice 2b, NT-1). */
  notificationsFanout: 'notifications.fanout',
  /** Sends one person's pushes that are due now ("immediately", NT-6). */
  notificationsPush: 'notifications.push',
  /** Every minute: pushes whose time has come (end of the quiet period, a bundle slot, a retry). */
  notificationsTick: 'notifications.tick',
  /** The virus check of a stored file (slice 2c, SC-1); retried while the scanner cannot be reached. */
  filesScan: 'files.scan',
  /** Pictures of a checked version and the text of a PDF (slice 2c, PV-1, PV-2). */
  filesProcess: 'files.process',
  /** Every hour: uploads that were never finished are dropped (UP-2). */
  filesCleanup: 'files.cleanup',
  /** An export a person asked for (slice 2d, EX-1, EX-2): made with their rights, in the background. */
  exportsRun: 'exports.run',
  /** Every night: exports past their keeping days are removed (EX-4). */
  exportsExpire: 'exports.expire',
  /** Every hour: the occurrences of recurring tasks that are due to be made (slice 2e, RC-2). */
  tasksRecurring: 'tasks.recurring',
  /** A record changed: its search row is built again or removed (slice 2f, SE-8). */
  searchIndex: 'search.index',
  /** Rebuild the search rows of one kind or all, in batches (slice 2f, SE-9). */
  searchReindex: 'search.reindex',
  /** Every night: read Info Board messages past their keeping days are archived (slice 2f, AR-4). */
  notificationsArchive: 'notifications.archive',
  /** Every Monday: the records whose retention period has ended (slice 2f, RT-4). */
  retentionScan: 'retention.scan',
  /** An uploaded import file: every row checked, nothing written (slice 2g, IM-3). */
  importsValidate: 'imports.validate',
  /** A checked import: the valid rows written (slice 2g, IM-5). */
  importsExecute: 'imports.execute',
  /** Every night: import rows and files past their keeping days are removed (slice 2g, IM-7). */
  importsExpire: 'imports.expire',
  /** Every night: error occurrences past their keeping days are removed; the groups stay (slice 2h, ER-8). */
  errorsPrune: 'errors.prune',
  /** Every night: job run rows past their keeping days are removed (slice 2h). */
  jobRunsPrune: 'job-runs.prune',
  /** Every minute: the interfaces whose check is due are checked; an outage and its end are told once (slice 2h, IF-2, IF-4). */
  interfacesCheck: 'interfaces.check',
  /** Slice 2h (BK-3, BK-5, PR-5): every hour, an overdue backup, a restore test coming up or due, a processor's review day. */
  backupsMonitor: 'backups.monitor',
  /** Build step 3, part 3: every hour, onboarding and offboarding messages, deactivations after the exit, representations. */
  hrTick: 'hr.tick',
  /** Build step 6, part 2: every minute, temporary statuses that ran out, forgotten sessions closed, clock reminders. */
  timeTick: 'time.tick',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Cron schedules, always in Europe/Berlin so daylight-saving changes don't shift them. */
export const SCHEDULES: ReadonlyArray<{ queue: QueueName; cron: string }> = [
  { queue: QUEUES.systemHeartbeat, cron: '*/5 * * * *' },
  // The 1st of each month, 03:10. The migrations create twelve months; this keeps three ahead.
  { queue: QUEUES.auditPartitionMaintenance, cron: '10 3 1 * *' },
  // Every night at 03:30.
  { queue: QUEUES.authCleanup, cron: '30 3 * * *' },
  // Just after midnight, and hourly as a safety net if the worker was down at midnight.
  { queue: QUEUES.modulesActivateGoLive, cron: '1 * * * *' },
  // Every minute: an access or a view ends within a minute of its time.
  { queue: QUEUES.supportExpire, cron: '* * * * *' },
  { queue: QUEUES.viewAsTimeout, cron: '* * * * *' },
  { queue: QUEUES.notificationsTick, cron: '* * * * *' },
  { queue: QUEUES.filesCleanup, cron: '17 * * * *' },
  { queue: QUEUES.exportsExpire, cron: '40 3 * * *' },
  { queue: QUEUES.tasksRecurring, cron: '5 * * * *' },
  { queue: QUEUES.notificationsArchive, cron: '50 2 * * *' },
  { queue: QUEUES.retentionScan, cron: '0 3 * * 1' },
  { queue: QUEUES.importsExpire, cron: '20 4 * * *' },
  { queue: QUEUES.errorsPrune, cron: '30 4 * * *' },
  { queue: QUEUES.jobRunsPrune, cron: '35 4 * * *' },
  { queue: QUEUES.interfacesCheck, cron: '* * * * *' },
  { queue: QUEUES.backupsMonitor, cron: '10 * * * *' },
  { queue: QUEUES.hrTick, cron: '25 * * * *' },
  // Every minute: a reminder 10 minutes after a planned start comes within a minute of its time.
  { queue: QUEUES.timeTick, cron: '* * * * *' },
];

export const JOB_TIMEZONE = 'Europe/Berlin';

function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

/** Deploy step, run as the owner after `prisma migrate deploy` (scripts/migrate.ts). Idempotent. */
export async function setupJobs(ownerUrl: string, appRole = 'elisapart_app'): Promise<void> {
  const boss = new PgBoss({ connectionString: ownerUrl, schema: JOB_SCHEMA, supervise: false, schedule: false, migrate: true, max: 2 });
  boss.on('error', (error) => {
    throw error;
  });
  await boss.start();
  try {
    for (const name of Object.values(QUEUES)) {
      if (!(await boss.getQueue(name))) await boss.createQueue(name);
    }
    const db = boss.getDb();
    for (const sql of [
      `GRANT USAGE ON SCHEMA ${JOB_SCHEMA} TO ${appRole}`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${JOB_SCHEMA} TO ${appRole}`,
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${JOB_SCHEMA} TO ${appRole}`,
      `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${JOB_SCHEMA} TO ${appRole}`,
    ]) {
      await db.executeSql(sql);
    }
  } finally {
    await boss.stop();
  }
}

const globalForBoss = globalThis as unknown as { elisapartSender?: Promise<PgBoss> };

/** The web process's pg-boss: sends jobs only. Started once per process. */
export function senderBoss(): Promise<PgBoss> {
  globalForBoss.elisapartSender ??= (async () => {
    const boss = new PgBoss({
      connectionString: connectionString(),
      schema: JOB_SCHEMA,
      supervise: false,
      schedule: false,
      migrate: false,
      max: 2,
    });
    boss.on('error', () => undefined); // surfaced through the failing send() call instead
    try {
      await boss.start();
    } catch (error) {
      // A start that failed half-way must not keep its connections (review 02, F-09).
      await boss.stop({ graceful: false }).catch(() => undefined);
      throw error;
    }
    return boss;
  })();
  // J-1 (review 01, F-14): a start that failed is not kept. The next job tries again, so a short
  // database outage does not stop every later invitation and reset mail until a restart.
  const starting = globalForBoss.elisapartSender;
  starting.catch(() => {
    if (globalForBoss.elisapartSender === starting) globalForBoss.elisapartSender = undefined;
  });
  return starting;
}

/** The worker's pg-boss: maintenance, cron and handlers. The worker owns its lifecycle. */
export function workerBoss(): PgBoss {
  return new PgBoss({ connectionString: connectionString(), schema: JOB_SCHEMA, migrate: false, max: 5 });
}

export async function stopSenderBoss(): Promise<void> {
  const sender = globalForBoss.elisapartSender;
  globalForBoss.elisapartSender = undefined;
  if (sender) await (await sender).stop();
}

export interface EnqueueOptions {
  /** One job per key while one is waiting or running (e.g. one PDF per month close). */
  singletonKey?: string;
  /** Run no earlier than this. */
  startAfter?: Date;
  retryLimit?: number;
  /** Seconds before a failed job is tried again; doubled each time with `retryBackoff`. */
  retryDelay?: number;
  retryBackoff?: boolean;
  /** With `retryBackoff`: the longest wait between two tries, in seconds (without it the wait doubles without end). */
  retryDelayMax?: number;
}

/**
 * Creates a job inside the caller's transaction (withScope). If the transaction rolls back, the job
 * was never there; if it commits, the job exists even if the process dies the next moment.
 */
export async function enqueue(tx: Tx, queue: QueueName, data: object, options: EnqueueOptions = {}): Promise<string | null> {
  const boss = await senderBoss();
  return boss.send(queue, data, { ...options, db: fromPrisma(tx) });
}
