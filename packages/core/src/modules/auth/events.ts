// The security log (AUTH-05; foundation plan A-8, S-6). One row per sign-in, failure, lock, unlock,
// session end, passkey and password change. Append-only; "suspicious" is decided here, at writing.
import type { Tx } from '../../db/scope';
import { newId } from '../../platform/ids';
import { notify } from '../../platform/notifications/notify';

export type SecurityEventType =
  | 'LOGIN_SUCCEEDED'
  | 'LOGIN_FAILED'
  | 'ACCOUNT_TEMP_LOCKED'
  | 'SESSION_LOCKED'
  | 'SESSION_UNLOCKED'
  | 'SESSION_ENDED'
  | 'PASSKEY_REGISTERED'
  | 'PASSKEY_REMOVED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_RESET_COMPLETED'
  | 'ACCOUNT_DEACTIVATED'
  | 'ACCOUNT_REACTIVATED'
  | 'NEW_DEVICE'
  | 'SIGNCOUNT_ANOMALY'
  | 'VIEW_AS_STARTED'
  | 'VIEW_AS_ENDED'
  | 'SUPPORT_ACCESS_STARTED'
  | 'SUPPORT_ACCESS_ENDED'
  // Build step 6, part 1: the reception phone (the database enum has had them since the identity migration).
  | 'KIOSK_REGISTERED'
  | 'KIOSK_REPLACED'
  | 'KIOSK_PIN_FAILED'
  | 'KIOSK_PIN_PAUSED'
  | 'KIOSK_PIN_ASSIGNED';

/** Where a request came from; set by the route wrapper. */
export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
}

export interface SecurityEventInput {
  type: SecurityEventType;
  userId?: string | null;
  emailAttempted?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
  /** The reception phone the event happened on (build step 6). */
  kioskDeviceId?: string | null;
  suspicious?: boolean;
  detail?: Record<string, unknown>;
  client?: ClientInfo;
  /** The time of the action; the same clock as the logic that decided it. */
  at?: Date;
}

export async function writeSecurityEvent(tx: Tx, input: SecurityEventInput): Promise<void> {
  await tx.securityEvent.createMany({
    data: {
      id: newId(),
      occurredAt: input.at ?? new Date(),
      type: input.type,
      userId: input.userId ?? null,
      emailAttempted: input.emailAttempted ?? null,
      sessionId: input.sessionId ?? null,
      deviceId: input.deviceId ?? null,
      kioskDeviceId: input.kioskDeviceId ?? null,
      suspicious: input.suspicious ?? false,
      ip: input.client?.ip ?? null,
      userAgent: input.client?.userAgent ?? null,
      detail: (input.detail ?? {}) as object,
    },
  });
  // NT-10 (slice 2b; AUTH-05, S-6): a suspicious mark tells the admins who manage the account's
  // sessions, once per account and hour; the worker checks each may see the account.
  if (input.suspicious && input.userId) {
    const at = input.at ?? new Date();
    const user = await tx.user.findUnique({ where: { id: input.userId }, select: { displayName: true } });
    await notify(tx, {
      event: 'security.sign-in.suspicious',
      recordType: 'User',
      recordId: input.userId,
      unitId: null,
      recipients: { accountAdmins: input.userId },
      actorUserId: input.userId,
      params: { name: user?.displayName ?? '' },
      dedupeKey: `suspicious:${input.userId}:${at.toISOString().slice(0, 13)}`,
    });
  }
}
