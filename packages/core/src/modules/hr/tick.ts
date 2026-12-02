// The job `hr.tick` (build step 3, part 3; review 06, F-18): the three parts run each by itself, as the
// notification tick's steps do. A part that fails is logged and kept as an error; the others still run.
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { runSensitiveGrantReminders } from '../access/granting.service';
import { runLifecycleTick } from './lifecycle.service';
import { runRepresentationTick } from './representation.service';

type Part = (now: Date) => Promise<object>;

const PARTS: Record<string, Part> = {
  lifecycle: runLifecycleTick,
  representation: runRepresentationTick,
  sensitiveGrants: runSensitiveGrantReminders,
};

/** `parts` is for tests: a part that fails on purpose. */
export async function runHrTick(now: Date = new Date(), parts: Record<string, Part> = PARTS): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(parts)) {
    try {
      Object.assign(summary, await run(now));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ job: 'hr.tick', step: name, err: error }, 'hr: a part of the hourly job failed');
      await captureError({ source: 'JOB', route: `hr.tick:${name}`, error });
      summary[`${name}Failed`] = message;
    }
  }
  return summary;
}
