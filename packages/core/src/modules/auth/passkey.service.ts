// Passkeys (AUTH-01, AUTH-03; foundation plan A-1, A-10, A-19…A-21). The device holds the private
// key and unlocks it with Face ID, fingerprint or its PIN; the portal stores the public key.
// SimpleWebAuthn does the WebAuthn parsing and signature checks; users, challenges and sessions are ours.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Tx } from '../../db/scope';
import { AppError } from '../../platform/errors';
import { lockPerson } from '../../platform/locks';
import { newId } from '../../platform/ids';
import { writeSecurityEvent, type ClientInfo } from './events';
import { assertMaySignIn, type SignedIn } from './password.service';
import {
  authTx,
  countFailedReauthentication,
  lockOpenSession,
  markReauthenticated,
  requireStepUp,
  startSession,
  stepUpValidUntil,
  type SessionState,
} from './session.service';

const CHALLENGE_LIFETIME_MS = 5 * 60_000;

/**
 * A passkey is bound to the relying-party id, a domain. Changing it later invalidates every passkey,
 * so production and staging each fix theirs before anyone registers (foundation plan, decision 5).
 */
export function relyingParty(): { id: string; origin: string; name: string } {
  const origin = process.env.APP_ORIGIN ?? 'http://localhost:3000';
  return { id: process.env.WEBAUTHN_RP_ID ?? new URL(origin).hostname, origin, name: 'ELISAPART' };
}

const toBytes = (base64url: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(base64url, 'base64url'));
const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const failed = () => new AppError('PASSKEY_VERIFICATION_FAILED', 422, 'The passkey could not be verified.');
const expired = () => new AppError('CHALLENGE_EXPIRED', 422, 'That took too long. Please try again.');

type ChallengePurpose = 'REGISTER' | 'AUTHENTICATE' | 'UNLOCK' | 'STEP_UP';

async function storeChallenge(
  tx: Tx,
  challenge: string,
  purpose: ChallengePurpose,
  owner: { userId?: string; sessionId?: string },
  now: Date,
): Promise<string> {
  const id = newId();
  await tx.authChallenge.create({
    data: {
      id,
      challenge: toBytes(challenge),
      purpose,
      userId: owner.userId ?? null,
      sessionId: owner.sessionId ?? null,
      expiresAt: new Date(now.getTime() + CHALLENGE_LIFETIME_MS),
    },
  });
  return id;
}

/** Takes a challenge out of circulation: it works once, for its purpose, within five minutes. */
async function consumeChallenge(
  tx: Tx,
  challengeId: string,
  purpose: ChallengePurpose,
  now: Date,
): Promise<{ challenge: string; userId: string | null; sessionId: string | null } | null> {
  const used = await tx.authChallenge.updateMany({
    where: { id: challengeId, purpose, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (used.count !== 1) return null;
  const row = await tx.authChallenge.findUniqueOrThrow({ where: { id: challengeId } });
  return { challenge: toBase64Url(row.challenge), userId: row.userId, sessionId: row.sessionId };
}

interface StoredPasskey {
  id: string;
  userId: string;
  credentialId: Uint8Array;
  publicKey: Uint8Array;
  signCount: bigint;
  transports: string[];
}

/** Checks an assertion against a stored passkey. Returns null when it does not verify. */
async function verifyAssertion(
  tx: Tx,
  passkey: StoredPasskey,
  response: AuthenticationResponseJSON,
  challenge: string,
  client: ClientInfo | undefined,
  now: Date,
): Promise<boolean> {
  const rp = relyingParty();
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: {
        id: toBase64Url(passkey.credentialId),
        publicKey: new Uint8Array(passkey.publicKey),
        counter: Number(passkey.signCount),
        transports: passkey.transports as AuthenticatorTransport[],
      },
    });
    if (!result.verified) return false;
    await tx.passkeyCredential.update({
      where: { id: passkey.id },
      data: {
        signCount: BigInt(result.authenticationInfo.newCounter),
        lastUsedAt: now,
        backedUp: result.authenticationInfo.credentialBackedUp,
      },
    });
    return true;
  } catch (error) {
    // A counter that goes backwards means the passkey may have been copied (S-6).
    if (error instanceof Error && /counter/i.test(error.message)) {
      await writeSecurityEvent(tx, {
        type: 'SIGNCOUNT_ANOMALY',
        userId: passkey.userId,
        suspicious: true,
        detail: { passkeyId: passkey.id },
        client,
        at: now,
      });
    }
    return false;
  }
}

const activePasskey = (tx: Tx, credentialId: string) =>
  tx.passkeyCredential.findFirst({ where: { credentialId: toBytes(credentialId), revokedAt: null } });

// ── Sign-in ────────────────────────────────────────────────────────────────────

/** Options for a sign-in without a user name: the device offers the passkeys it holds for this site. */
export async function passkeySignInOptions(
  now: Date = new Date(),
): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const options = await generateAuthenticationOptions({ rpID: relyingParty().id, userVerification: 'required', allowCredentials: [] });
  const challengeId = await authTx((tx) => storeChallenge(tx, options.challenge, 'AUTHENTICATE', {}, now));
  return { challengeId, options };
}

export interface PasskeySignInInput {
  challengeId: string;
  response: AuthenticationResponseJSON;
  deviceKey?: string | null;
  /** S-7: the session cookie the browser still sent; that session ends with the sign-in. */
  previousSessionToken?: string | null;
  client: ClientInfo;
  now?: Date;
}

export async function signInWithPasskey(input: PasskeySignInInput): Promise<SignedIn> {
  const now = input.now ?? new Date();
  const outcome = await authTx(async (tx): Promise<{ error: AppError } | { signedIn: SignedIn }> => {
    const challenge = await consumeChallenge(tx, input.challengeId, 'AUTHENTICATE', now);
    if (!challenge) return { error: expired() };
    const passkey = await activePasskey(tx, input.response.id);
    if (!passkey) return { error: failed() };
    // Review 07, F-16: the person before the passkey's row (its counter is written when it is verified), the
    // order of removing a passkey: the two met in a deadlock when they came at once.
    await lockPerson(tx, passkey.userId);
    if (!(await verifyAssertion(tx, passkey, input.response, challenge.challenge, input.client, now))) {
      await writeSecurityEvent(tx, {
        type: 'LOGIN_FAILED',
        userId: passkey.userId,
        detail: { method: 'PASSKEY' },
        client: input.client,
        at: now,
      });
      return { error: failed() };
    }
    const user = await tx.user.findUniqueOrThrow({ where: { id: passkey.userId } });
    try {
      await assertMaySignIn(user, now, tx);
    } catch (error) {
      if (error instanceof AppError) return { error };
      throw error;
    }
    const session = await startSession(tx, {
      user,
      method: 'PASSKEY',
      deviceKey: input.deviceKey,
      previousSessionToken: input.previousSessionToken,
      client: input.client,
      now,
    });
    return {
      signedIn: {
        ...session,
        user: { id: user.id, displayName: user.displayName, kind: user.kind, locale: user.locale },
        restricted: false,
      },
    };
  });
  if ('error' in outcome) throw outcome.error;
  return outcome.signedIn;
}

// ── Unlock and step-up ─────────────────────────────────────────────────────────

/** Options for the lock screen or a step-up: only this person's own passkeys are accepted. */
export async function passkeyReauthOptions(
  session: SessionState,
  now: Date = new Date(),
): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  return authTx(async (tx) => {
    const passkeys = await tx.passkeyCredential.findMany({ where: { userId: session.userId, revokedAt: null } });
    const options = await generateAuthenticationOptions({
      rpID: relyingParty().id,
      userVerification: 'required',
      allowCredentials: passkeys.map((p) => ({
        id: toBase64Url(p.credentialId),
        transports: p.transports as AuthenticatorTransport[],
      })),
    });
    const challengeId = await storeChallenge(
      tx,
      options.challenge,
      session.locked ? 'UNLOCK' : 'STEP_UP',
      { userId: session.userId, sessionId: session.sessionId },
      now,
    );
    return { challengeId, options };
  });
}

export async function reauthenticateWithPasskey(
  session: SessionState,
  input: { challengeId: string; response: AuthenticationResponseJSON },
  client: ClientInfo,
  now: Date = new Date(),
): Promise<{ validUntil: Date }> {
  const outcome = await authTx(async (tx): Promise<{ error: AppError } | { validUntil: Date }> => {
    const over = await lockOpenSession(tx, session.sessionId);
    if (over) return { error: over };
    const challenge = await consumeChallenge(tx, input.challengeId, session.locked ? 'UNLOCK' : 'STEP_UP', now);
    if (!challenge || challenge.sessionId !== session.sessionId) return { error: expired() };
    const passkey = await activePasskey(tx, input.response.id);
    // Someone else's passkey never unlocks this session.
    const verified =
      passkey?.userId === session.userId && (await verifyAssertion(tx, passkey, input.response, challenge.challenge, client, now));
    if (!verified) {
      const error = await countFailedReauthentication(tx, session, client, now);
      return {
        error:
          error.code === 'INVALID_CREDENTIALS'
            ? new AppError('PASSKEY_VERIFICATION_FAILED', 422, 'The passkey could not be verified.', error.details)
            : error,
      };
    }
    await markReauthenticated(tx, session, client, now);
    return { validUntil: await stepUpValidUntil(tx, now) };
  });
  if ('error' in outcome) throw outcome.error;
  return outcome;
}

// ── Registration ───────────────────────────────────────────────────────────────

async function registrationOptions(
  tx: Tx,
  user: { id: string; email: string; displayName: string },
  owner: { sessionId?: string },
  now: Date,
) {
  const rp = relyingParty();
  const existing = await tx.passkeyCredential.findMany({ where: { userId: user.id, revokedAt: null } });
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: user.email,
    userDisplayName: user.displayName,
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    // A discoverable credential, so sign-in needs no user name; always with user verification.
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: existing.map((p) => ({
      id: toBase64Url(p.credentialId),
      transports: p.transports as AuthenticatorTransport[],
    })),
  });
  const challengeId = await storeChallenge(tx, options.challenge, 'REGISTER', { userId: user.id, ...owner }, now);
  return { challengeId, options };
}

/** Verifies a registration and stores the passkey. Used by the account page and by invitations. */
export async function storePasskey(
  tx: Tx,
  userId: string,
  input: { challengeId: string; response: RegistrationResponseJSON; name: string },
  client: ClientInfo | undefined,
  now: Date,
): Promise<{ error: AppError } | { passkeyId: string }> {
  const challenge = await consumeChallenge(tx, input.challengeId, 'REGISTER', now);
  if (!challenge || challenge.userId !== userId) return { error: expired() };
  const rp = relyingParty();
  let info;
  try {
    const result = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
    if (!result.verified) return { error: failed() };
    info = result.registrationInfo;
  } catch {
    return { error: failed() };
  }
  const credentialId = toBytes(info.credential.id);
  if (await tx.passkeyCredential.findUnique({ where: { credentialId } })) {
    return { error: new AppError('CREDENTIAL_EXISTS', 409, 'This passkey is already registered.') };
  }
  const passkeyId = newId();
  await tx.passkeyCredential.create({
    data: {
      id: passkeyId,
      userId,
      credentialId,
      publicKey: new Uint8Array(info.credential.publicKey),
      signCount: BigInt(info.credential.counter),
      transports: info.credential.transports ?? [],
      aaguid: /^[0-9a-f-]{36}$/i.test(info.aaguid) ? info.aaguid : null,
      backupEligible: info.credentialDeviceType === 'multiDevice',
      backedUp: info.credentialBackedUp,
      name: input.name,
      createdAt: now,
    },
  });
  await writeSecurityEvent(tx, { type: 'PASSKEY_REGISTERED', userId, detail: { passkeyId, name: input.name }, client, at: now });
  return { passkeyId };
}

export async function passkeyRegistrationOptions(
  session: SessionState,
  now: Date = new Date(),
): Promise<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }> {
  return authTx(async (tx) => {
    await requireStepUp(tx, session, now);
    const user = await tx.user.findUniqueOrThrow({ where: { id: session.userId }, select: { id: true, email: true, displayName: true } });
    return registrationOptions(tx, user, { sessionId: session.sessionId }, now);
  });
}

export async function registerPasskey(
  session: SessionState,
  input: { challengeId: string; response: RegistrationResponseJSON; name: string },
  client: ClientInfo,
  now: Date = new Date(),
): Promise<{ id: string; name: string }> {
  const outcome = await authTx(async (tx) => {
    await lockPerson(tx, session.userId);
    await requireStepUp(tx, session, now);
    const stored = await storePasskey(tx, session.userId, input, client, now);
    if ('error' in stored) return stored;
    // Registering proves possession of the new passkey with user verification, so a session that
    // was restricted to security setup becomes a full one without a second sign-in.
    if (session.restricted) await tx.session.update({ where: { id: session.sessionId }, data: { authMethod: 'PASSKEY' } });
    return stored;
  });
  if ('error' in outcome) throw outcome.error;
  return { id: outcome.passkeyId, name: input.name };
}

export { registrationOptions as passkeyRegistrationOptionsFor };
