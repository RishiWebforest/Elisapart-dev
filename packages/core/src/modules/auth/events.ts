// The security log (AUTH-05; foundation plan A-8, S-6). One row per sign-in, failure, lock, unlock,
// session end, passkey and password change. Append-only; "suspicious" is decided here, at writing.
import type { Tx } from '../../db/scope';
import { newId } from '../../platform/ids';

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
  | 'SUPPORT_ACCESS_ENDED';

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
      suspicious: input.suspicious ?? false,
      ip: input.client?.ip ?? null,
      userAgent: input.client?.userAgent ?? null,
      detail: (input.detail ?? {}) as object,
    },
  });
}
