// Keeping an error (slice 2h part 1; PLAT-58, PLAT-59; rules ER-1 to ER-6, decision D-6). Called by the
// route wrapper for an API call that ends in a 500, by Next.js's hook for a page that fails to render, and
// by the worker for a job that fails. It writes a summary without personal data as one occurrence of its
// group (identical failures share a fingerprint), gives it the reference a person can quote (`E-` and
// five characters), and tells system administration about a new group or one that fails again.
//
// ER-5, the rule everything here follows: keeping an error never makes the failure worse. It runs as the
// system in a short transaction of its own, never throws (a failure to keep an error is logged only),
// never keeps an error that happened while keeping one, and stores at most `MAX_PER_HOUR` occurrences of
// a group per hour; the rest are counted.
import { AsyncLocalStorage } from 'node:async_hooks';
import { systemScope, withScope } from '../../db/scope';
import { currentContext } from '../context';
import { isAppError } from '../errors';
import { newId, shortReference } from '../ids';
import { isUuid } from '../lists';
import { logger } from '../logger';
import { notify } from '../notifications/notify';
import { releaseVersion } from '../release';
import { fingerprintOf, moduleOf, routePattern, summarise } from './summary';

export type ErrorSource = 'API' | 'PAGE' | 'JOB';

export interface CaptureInput {
  source: ErrorSource;
  /** The API path, the page's path or the job's queue. */
  route: string | null;
  error: unknown;
  /** The framework's own code of a failed page (Next.js `digest`), to find the reference from the error page. */
  digest?: string | null;
  userId?: string | null;
  unitId?: string | null;
}

export interface CapturedError {
  eventId: string | null;
  groupId: string;
  reference: string;
}

/** ER-5: occurrences of one group stored per hour; beyond it they are counted on the group only. */
export const MAX_PER_HOUR = 20;

const capturing = new AsyncLocalStorage<true>();

/**
 * Keeps the error and answers its reference; null when it could not be kept (the caller then shows what
 * it showed before). Never throws.
 */
export async function captureError(input: CaptureInput): Promise<CapturedError | null> {
  // An error while keeping an error is not kept (it would keep itself for ever).
  if (capturing.getStore()) return null;
  try {
    return await capturing.run(true, () => keep(input));
  } catch (failure) {
    logger.error({ err: failure }, 'an error could not be kept');
    return null;
  }
}

async function keep(input: CaptureInput): Promise<CapturedError> {
  const context = currentContext();
  const summary = summarise(input.error);
  const route = routePattern(input.route);
  const module = moduleOf(input.source, route);
  const code = isAppError(input.error) ? input.error.code : null;
  const fingerprint = fingerprintOf(input.source, route, summary, code);
  const title = `${summary.kind}: ${summary.message}`.slice(0, 200);
  const release = releaseVersion();
  const userId = input.userId ?? context?.userId ?? null;
  const unitId = input.unitId ?? context?.unitId ?? null;
  const requestId = context?.requestId && isUuid(context.requestId) ? context.requestId : null;
  const now = new Date();

  return withScope(systemScope('keep an error'), async (tx) => {
    // The group: made by the first occurrence; a second one at the same moment finds it.
    const groupId = newId();
    const made = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO error_groups (id, fingerprint, source, module, title, error_code, route, first_seen_at, last_seen_at, last_release)
      VALUES (${groupId}::uuid, ${fingerprint}, ${input.source}::error_source, ${module}, ${title}, ${code}, ${route}, ${now}, ${now}, ${release})
      ON CONFLICT (fingerprint) DO NOTHING
      RETURNING id`;
    const isNew = made.length > 0;
    const [group] = await tx.$queryRaw<{ id: string; state: 'OPEN' | 'COMPLETED'; last_reference: string | null }[]>`
      SELECT id, state, last_reference FROM error_groups WHERE fingerprint = ${fingerprint} FOR UPDATE`;
    if (!group) throw new Error('the error group vanished');
    const again = !isNew && group.state === 'COMPLETED';

    // ER-5: a flood of the same error is counted, not stored one by one.
    const recent = isNew
      ? 0
      : await tx.errorEvent.count({ where: { groupId: group.id, occurredAt: { gt: new Date(now.getTime() - 3_600_000) } } });
    let reference = group.last_reference;
    let eventId: string | null = null;
    if (recent < MAX_PER_HOUR || !reference) {
      reference = shortReference('E');
      while (await tx.errorEvent.findUnique({ where: { reference }, select: { id: true } })) reference = shortReference('E');
      eventId = newId();
      await tx.errorEvent.create({
        data: {
          id: eventId,
          groupId: group.id,
          reference,
          occurredAt: now,
          source: input.source,
          route,
          module,
          unitId: unitId && isUuid(unitId) ? unitId : null,
          userId: userId && isUuid(userId) ? userId : null,
          requestId,
          digest: input.digest?.slice(0, 100) ?? null,
          kind: summary.kind,
          message: summary.message,
          frames: summary.frames,
          errorCode: code,
          release,
        },
      });
    }
    await tx.errorGroup.update({
      where: { id: group.id },
      data: {
        lastSeenAt: now,
        lastRelease: release,
        lastReference: reference,
        ...(isNew ? {} : { eventCount: { increment: 1 } }),
        // ER-7: the same error again reopens a completed group.
        ...(again ? { state: 'OPEN' as const, completedAt: null, completedById: null, version: { increment: 1 } } : {}),
      },
    });
    // ER-6: system administration is told about a new group and about one that fails again, once.
    if (isNew || again) {
      await notify(tx, {
        event: 'errors.group.new',
        recordType: 'ErrorGroup',
        recordId: group.id,
        unitId: null,
        recipients: { groupHolders: { right: 'admin.system_status_view' } },
        actorUserId: null,
        params: { title, module, reference, again: again ? 'yes' : 'no' },
        // One message per telling: a new group, and each time a completed one fails again.
        dedupeKey: `errors.group.new:${group.id}:${reference}`,
      });
    }
    return { eventId, groupId: group.id, reference };
  });
}

/**
 * The reference of a failed page, by the framework's code the error page holds (ER-2, ER-10).
 *
 * A person finds their own failure and nobody else's: the occurrence carries the person whose session the
 * failing request had (the page hook reads it from the request). The framework's code is the same for the
 * same failure whoever met it, so an occurrence without a person is not handed to whoever asks first
 * (review 04, F-25): it stays with system administration, and the page shows the framework's code.
 */
export async function errorReferenceFor(userId: string, digest: string): Promise<string | null> {
  if (!digest || digest.length > 100) return null;
  return withScope(systemScope('a person finds the reference of their own failed page'), async (tx) => {
    const event = await tx.errorEvent.findFirst({
      where: { digest, userId, occurredAt: { gt: new Date(Date.now() - 86_400_000) } },
      orderBy: { occurredAt: 'desc' },
      select: { reference: true },
    });
    return event?.reference ?? null;
  });
}
