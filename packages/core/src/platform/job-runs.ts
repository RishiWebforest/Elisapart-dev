// JobRunLog (area 02; PLAT-57, PLAT-58; shown on SA-16 from step 2): one row per job run, written by
// the worker. Insert-only for the app role.
import { systemScope, withScope } from '../db/scope';
import { newId } from './ids';

export type JobRunStatus = 'SUCCEEDED' | 'FAILED' | 'SKIPPED';

export interface JobRun {
  jobType: string;
  jobId?: string;
  unitId?: string | null;
  startedAt: Date;
  finishedAt: Date;
  status: JobRunStatus;
  summary?: Record<string, unknown>;
  /** Slice 2h: the kept error of a failed run. */
  errorEventId?: string | null;
}

export async function recordJobRun(run: JobRun): Promise<void> {
  await withScope(systemScope(`job run ${run.jobType}`), (tx) =>
    tx.jobRunLog.create({
      data: {
        id: newId(),
        jobType: run.jobType,
        jobId: run.jobId ?? null,
        unitId: run.unitId ?? null,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        status: run.status,
        summary: (run.summary ?? {}) as object,
        errorEventId: run.errorEventId ?? null,
      },
    }),
  );
}
