// E-mailed links: password reset and invitation (foundation plan A-13…A-16, A-23, A-24).
// A link carries a random secret in its URL fragment; the database holds the SHA-256. A link works
// once, for its purpose, until it expires; asking for a new one invalidates the open ones.
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import type { Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { lockPerson } from '../../platform/locks';
import { newId } from '../../platform/ids';
import { enqueue, QUEUES } from '../../platform/jobs';
import { mailTransport } from '../../platform/mail/transport';
import { renderAccountMail, validity, type AccountMailKind } from '../../platform/mail/templates';
import { computeEffectiveGrants } from '../../platform/rights/engine/compute';
import { loadGrantInputs } from '../../platform/rights/engine/load';
import { AUTH_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { languageRows, offeredAmong } from '../../platform/languages/offered';
import { hashPassword, hashSecret, newSecret } from './crypto';
import { writeSecurityEvent, type ClientInfo } from './events';
import { passkeyRegistrationOptionsFor, relyingParty, storePasskey } from './passkey.service';
import type { SignedIn } from './password.service';
import { authTx, endSession, startSession } from './session.service';

type TokenPurpose = 'PASSWORD_RESET' | 'INVITATION';

const invalidLink = () => new AppError('LINK_INVALID_OR_EXPIRED', 422, 'This link is no longer valid. Please ask for a new one.');
const normaliseEmail = (email: string) => email.trim().toLowerCase();

/** Where the link leads (COM-02). The secret is in the fragment, which browsers never send to a server. */
export const accountLink = (secret: string) => `${relyingParty().origin}/login/reset#token=${secret}`;

async function validityMinutes(tx: Tx, purpose: TokenPurpose): Promise<number> {
  return purpose === 'PASSWORD_RESET'
    ? getSetting(tx, AUTH_SETTINGS.passwordResetValidityMinutes)
    : (await getSetting(tx, AUTH_SETTINGS.invitationValidityDays)) * 1440;
}

/** Issues a new link secret and invalidates the open ones of the same purpose. */
export async function issueAccountToken(
  tx: Tx,
  userId: string,
  purpose: TokenPurpose,
  options: { requestedIp?: string | null; now?: Date } = {},
): Promise<{ secret: string; expiresAt: Date; minutes: number }> {
  const now = options.now ?? new Date();
  const minutes = await validityMinutes(tx, purpose);
  await tx.accountToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: now } });
  const token = newSecret();
  const expiresAt = new Date(now.getTime() + minutes * 60_000);
  await tx.accountToken.create({
    data: { id: newId(), userId, purpose, tokenHash: token.hash, expiresAt, requestedIp: options.requestedIp ?? null, createdAt: now },
  });
  return { secret: token.secret, expiresAt, minutes };
}

async function openToken(tx: Tx, secret: string, now: Date, purpose?: TokenPurpose) {
  const token = await tx.accountToken.findUnique({ where: { tokenHash: hashSecret(secret) }, include: { user: true } });
  if (!token || token.usedAt || token.expiresAt <= now || (purpose && token.purpose !== purpose)) return null;
  if (token.purpose === 'PASSWORD_RESET' && token.user.status !== 'ACTIVE') return null;
  if (token.purpose === 'INVITATION' && token.user.status !== 'INVITED') return null;
  return token;
}

/**
 * T-2 (review 01, F-05): a link is used up in one step. Of two completions at the same moment the
 * second finds it used and fails; everything it did in its transaction is undone.
 */
async function useToken(tx: Tx, tokenId: string, now: Date): Promise<void> {
  const used = await tx.accountToken.updateMany({ where: { id: tokenId, usedAt: null }, data: { usedAt: now } });
  if (used.count !== 1) throw invalidLink();
}

/** T-1: open links of an account stop working (its address was corrected, or its password changed). */
export async function invalidateAccountTokens(tx: Tx, userId: string, now: Date, purpose?: TokenPurpose): Promise<number> {
  const closed = await tx.accountToken.updateMany({
    where: { userId, usedAt: null, ...(purpose ? { purpose } : {}) },
    data: { usedAt: now },
  });
  return closed.count;
}

const maskEmail = (email: string) => email.replace(/^(.)[^@]*/, '$1•••');

/** What the link page needs before showing its form. */
export async function checkAccountToken(
  secret: string,
  now: Date = new Date(),
): Promise<{ purpose: TokenPurpose; email: string; passkeyRequired: boolean }> {
  const token = await authTx((tx) => openToken(tx, secret, now));
  if (!token || token.purpose === 'PASSKEY_ENROLMENT') throw invalidLink();
  return { purpose: token.purpose, email: maskEmail(token.user.email), passkeyRequired: token.user.passkeyRequired };
}

/**
 * "Forgot password": always succeeds from the caller's view, whether or not the address has an
 * account (A-13). One request per address within the cooldown.
 */
export async function requestPasswordReset(input: { email: string; client: ClientInfo; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  const email = normaliseEmail(input.email);
  const outcome = await authTx(async (tx): Promise<{ error?: AppError }> => {
    // Review 05 fixes (the open point of 20 Nov): a lock on the address first, as sign-in has, so two requests
    // at the same moment are looked at one after the other and the second waits out the cooldown.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auth.reset:${email}`}, 0))::text AS locked`;
    const cooldownSeconds = await getSetting(tx, AUTH_SETTINGS.tokenResendCooldownSeconds);
    const recent = await tx.securityEvent.findFirst({
      where: {
        type: 'PASSWORD_RESET_REQUESTED',
        emailAttempted: email,
        occurredAt: { gt: new Date(now.getTime() - cooldownSeconds * 1000) },
      },
      orderBy: { occurredAt: 'desc' },
    });
    if (recent) {
      const wait = Math.max(1, Math.ceil((recent.occurredAt.getTime() + cooldownSeconds * 1000 - now.getTime()) / 1000));
      return {
        error: new AppError('RESEND_TOO_SOON', 429, 'A link was just sent. Please wait a moment.', [
          { field: 'retryAfter', code: String(wait), message: 'Seconds until the next request' },
        ]),
      };
    }
    const user = await tx.user.findUnique({ where: { email }, select: { id: true, status: true, kind: true } });
    const eligible = user && user.status === 'ACTIVE' && user.kind !== 'SYSTEM';
    await writeSecurityEvent(tx, {
      type: 'PASSWORD_RESET_REQUESTED',
      userId: eligible ? user.id : null,
      emailAttempted: email,
      client: input.client,
      at: now,
    });
    if (eligible) await enqueue(tx, QUEUES.mailSend, { kind: 'PASSWORD_RESET', userId: user.id, requestedIp: input.client.ip });
    return {};
  });
  if (outcome.error) throw outcome.error;
}

/** A new password: long enough, and typed the same twice (A-15). */
export async function assertNewPassword(tx: Tx, password: string, passwordRepeat: string): Promise<void> {
  const minLength = await getSetting(tx, AUTH_SETTINGS.passwordMinLength);
  const details = [
    ...(password.length < minLength ? [{ field: 'password', code: 'too_short', message: `At least ${minLength} characters` }] : []),
    ...(password !== passwordRepeat ? [{ field: 'passwordRepeat', code: 'mismatch', message: 'The two entries differ' }] : []),
  ];
  if (details.length) throw new AppError('VALIDATION_ERROR', 400, 'The new password is not valid.', details);
}

export async function setPassword(tx: Tx, userId: string, password: string, now: Date): Promise<void> {
  const hash = await hashPassword(password);
  await tx.passwordCredential.upsert({
    where: { userId },
    create: { userId, hash, changedAt: now },
    update: { hash, changedAt: now, mustChange: false, failedAttempts: 0, lastFailedAt: null },
  });
  // T-1: a reset link asked for before this change no longer works.
  await invalidateAccountTokens(tx, userId, now, 'PASSWORD_RESET');
}

/**
 * Ends every open session of a user, optionally keeping one. Returns how many ended. It takes the
 * person's lock first: whoever ends several sessions of one person waits for anyone else doing so
 * (a password change, an admin, a deactivation). A caller that also locks one session takes the
 * person's lock itself, before that session (platform/locks.ts).
 */
export async function endSessionsOf(
  tx: Tx,
  userId: string,
  reason: Parameters<typeof endSession>[2],
  options: { exceptSessionId?: string; endedById?: string | null; client?: ClientInfo; now?: Date } = {},
): Promise<number> {
  await lockPerson(tx, userId);
  const open = await tx.session.findMany({
    where: { userId, endedAt: null, ...(options.exceptSessionId ? { id: { not: options.exceptSessionId } } : {}) },
    select: { id: true },
  });
  for (const session of open) await endSession(tx, session.id, reason, options);
  return open.length;
}

interface LinkInput {
  token: string;
  deviceKey?: string | null;
  /** S-7: the session cookie the browser still sent; that session ends with the sign-in. */
  previousSessionToken?: string | null;
  client: ClientInfo;
  now?: Date;
}

const signedIn = (
  session: Awaited<ReturnType<typeof startSession>>,
  user: { id: string; displayName: string; kind: string; locale: string; passkeyRequired: boolean },
  method: 'PASSKEY' | 'RECOVERY_LINK',
): SignedIn => ({
  ...session,
  user: { id: user.id, displayName: user.displayName, kind: user.kind, locale: user.locale },
  restricted: user.passkeyRequired && method !== 'PASSKEY',
});

/**
 * P-10: a support account signs in only while a support access runs (review 01, F-02). A link still
 * saves its password or passkey; the session is what it does not get.
 */
async function supportWaits(tx: Tx, user: { id: string; kind: string }, now: Date): Promise<boolean> {
  if (user.kind !== 'SUPPORT') return false;
  // Review 05 fixes: read in the link's own transaction, never on a second connection.
  const grants = computeEffectiveGrants(await loadGrantInputs(tx, user.id, now));
  return grants.unitIds.length === 0 && !grants.groupLevel;
}

const savedButInactive = () => new AppError('SUPPORT_ACCESS_INACTIVE', 403, 'Saved. Sign in when your support access starts.');

/** Sets the new password, ends every session of the user, sends a notice and signs in fresh (A-16). */
export async function completePasswordReset(input: LinkInput & { password: string; passwordRepeat: string }): Promise<SignedIn> {
  const now = input.now ?? new Date();
  const result = await authTx(async (tx): Promise<SignedIn | null> => {
    const token = await openToken(tx, input.token, now, 'PASSWORD_RESET');
    if (!token) throw invalidLink();
    await assertNewPassword(tx, input.password, input.passwordRepeat);
    // Review 08, F-21: the person before the password row, the order of a password sign-in (review 07, F-16).
    await lockPerson(tx, token.userId);
    await useToken(tx, token.id, now);
    await setPassword(tx, token.userId, input.password, now);
    await endSessionsOf(tx, token.userId, 'PASSWORD_RESET', { client: input.client, now });
    await writeSecurityEvent(tx, { type: 'PASSWORD_RESET_COMPLETED', userId: token.userId, client: input.client, at: now });
    await enqueue(tx, QUEUES.mailSend, { kind: 'PASSWORD_CHANGED', userId: token.userId });
    if (await supportWaits(tx, token.user, now)) return null;
    const session = await startSession(tx, {
      user: token.user,
      method: 'RECOVERY_LINK',
      deviceKey: input.deviceKey,
      previousSessionToken: input.previousSessionToken,
      client: input.client,
      now,
    });
    return signedIn(session, token.user, 'RECOVERY_LINK');
  });
  if (!result) throw savedButInactive();
  return result;
}

/** First sign-in from an invitation with a password: the account becomes active (A-23). */
export async function completeInvitationWithPassword(input: LinkInput & { password: string; passwordRepeat: string }): Promise<SignedIn> {
  const now = input.now ?? new Date();
  const result = await authTx(async (tx): Promise<SignedIn | null> => {
    const token = await openToken(tx, input.token, now, 'INVITATION');
    if (!token) throw invalidLink();
    await assertNewPassword(tx, input.password, input.passwordRepeat);
    // Review 09, F-09 (decision 7): the person before the link and the password row, as the reset does (review 08,
    // F-21) and as the invitation's mail does (the person, then the earlier link it closes).
    await lockPerson(tx, token.userId);
    await useToken(tx, token.id, now);
    await setPassword(tx, token.userId, input.password, now);
    const user = await tx.user.update({ where: { id: token.userId }, data: { status: 'ACTIVE' } });
    if (await supportWaits(tx, user, now)) return null;
    const session = await startSession(tx, {
      user,
      method: 'RECOVERY_LINK',
      deviceKey: input.deviceKey,
      previousSessionToken: input.previousSessionToken,
      client: input.client,
      now,
    });
    return signedIn(session, user, 'RECOVERY_LINK');
  });
  if (!result) throw savedButInactive();
  return result;
}

/** First sign-in from an invitation with a passkey: registration options for the invited account. */
export async function invitationPasskeyOptions(secret: string, now: Date = new Date()) {
  return authTx(async (tx) => {
    const token = await openToken(tx, secret, now, 'INVITATION');
    if (!token) throw invalidLink();
    return passkeyRegistrationOptionsFor(tx, token.user, {}, now);
  });
}

export async function completeInvitationWithPasskey(
  input: LinkInput & { challengeId: string; response: RegistrationResponseJSON; name: string },
): Promise<SignedIn> {
  const now = input.now ?? new Date();
  const outcome = await authTx(async (tx): Promise<{ error: AppError } | { signedIn: SignedIn }> => {
    const token = await openToken(tx, input.token, now, 'INVITATION');
    if (!token) return { error: invalidLink() };
    const stored = await storePasskey(tx, token.userId, input, input.client, now);
    if ('error' in stored) return stored;
    await useToken(tx, token.id, now);
    const user = await tx.user.update({ where: { id: token.userId }, data: { status: 'ACTIVE' } });
    if (await supportWaits(tx, user, now)) return { error: savedButInactive() };
    const session = await startSession(tx, {
      user,
      method: 'PASSKEY',
      deviceKey: input.deviceKey,
      previousSessionToken: input.previousSessionToken,
      client: input.client,
      now,
    });
    return { signedIn: signedIn(session, user, 'PASSKEY') };
  });
  if ('error' in outcome) throw outcome.error;
  return outcome.signedIn;
}

export interface AccountMailJob {
  kind: AccountMailKind;
  userId: string;
  requestedIp?: string | null;
}

/**
 * The `mail.send` job. The link's secret is created here, at sending time, so it exists only in the
 * e-mail and in this process: the job row in the database never holds it.
 */
export async function sendAccountMail(job: AccountMailJob): Promise<{ sent: boolean }> {
  // LG-7: the mail is in the person's language while it is offered, else German. Read before the transaction.
  const languages = await languageRows();
  const message = await authTx(async (tx) => {
    // The account is locked while its link is made, so a correction of the address either comes
    // first (the mail goes to the new address) or afterwards (and closes this link); review 02, F-09.
    await lockPerson(tx, job.userId);
    const user = await tx.user.findUnique({ where: { id: job.userId } });
    if (!user || user.kind === 'SYSTEM') return null;
    const locale = offeredAmong(languages, user.locale);
    if (job.kind === 'PASSWORD_CHANGED') return { to: user.email, ...renderAccountMail(job.kind, locale, { name: user.displayName }) };
    if (user.status !== (job.kind === 'INVITATION' ? 'INVITED' : 'ACTIVE')) return null;
    const token = await issueAccountToken(tx, user.id, job.kind, { requestedIp: job.requestedIp });
    return {
      to: user.email,
      ...renderAccountMail(job.kind, locale, {
        name: user.displayName,
        link: accountLink(token.secret),
        validFor: validity(token.minutes, locale),
      }),
    };
  });
  if (!message) return { sent: false };
  await mailTransport().send(message);
  return { sent: true };
}
