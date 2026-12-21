// Build step 6, part 1 (docs/plans/time-clock.md, decisions 3 and 13): the reception phone's secrets.
// - The device key: a random secret in an http-only cookie, made like a session token (`auth/crypto.ts`); only its
//   SHA-256 hash is stored (`kiosk_devices.token_hash`, a protected field).
// - A PIN's digest: HMAC-SHA-256 with the server secret `KIOSK_PIN_PEPPER` (never in the database); the key id is kept
//   with each PIN so the secret can be changed later.
// - Part 4 (T-25, T-42, decision 4): a PIN's offline check value for one phone, PBKDF2-SHA-256 of the PIN with a salt of
//   that phone. The salt is derived from the same secret and the phone's id (stable, different per phone, sent to the
//   phone with its list); the phone works out the same value for a typed PIN and compares it with its list.
// - The ticket a right PIN gives: the device, the person and an end time, signed with a key derived from the same
//   secret; valid until the phone returns to its PIN pad (T-28).
import { createHmac, pbkdf2, randomInt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError, NotSetUpError } from '../../platform/errors';
import { hashSecret, newSecret } from '../auth/crypto';

export const PEPPER_KEY_ID = 'k1';

function pepper(): Buffer {
  const value = process.env.KIOSK_PIN_PEPPER ?? '';
  if (value.length < 32) throw new NotSetUpError('KIOSK_PIN_PEPPER is not set (at least 32 characters).');
  return Buffer.from(value, 'utf8');
}

/** A new device key and its hash. The key goes into the cookie once; the hash into the table. */
export function newDeviceKey(): { key: string; hash: Uint8Array<ArrayBuffer> } {
  const { secret, hash } = newSecret();
  return { key: secret, hash };
}

export const deviceKeyHash = (key: string): Uint8Array<ArrayBuffer> => hashSecret(key);

/** The digest of a PIN, as stored. */
export const pinDigest = (pin: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(createHmac('sha256', pepper()).update(`pin:${pin}`, 'utf8').digest());

/** A random PIN of `length` digits (leading zeros kept). */
export const randomPin = (length: number): string => String(randomInt(0, 10 ** length)).padStart(length, '0');

const ticketKey = () => createHmac('sha256', pepper()).update('kiosk-ticket', 'utf8').digest();
const sign = (payload: string) => createHmac('sha256', ticketKey()).update(payload, 'utf8').digest('base64url');

/** The ticket of one person on one phone until `until`, naming the PIN it came from (review 10 F-06). */
export function issueTicket(deviceId: string, employeeId: string, pinId: string, until: Date): string {
  const payload = Buffer.from(JSON.stringify({ d: deviceId, e: employeeId, p: pinId, u: until.getTime() }), 'utf8').toString('base64url');
  return `${payload}.${sign(payload)}`;
}

const ticketExpired = () => new AppError('KIOSK_TICKET_EXPIRED', 401, 'Please enter your PIN again.');

/**
 * The person a ticket names and the PIN it came from, when it was made for this phone and has not run out; otherwise
 * `KIOSK_TICKET_EXPIRED`. Whether that PIN is still the person's active one is asked under the person's lock.
 */
export function personOfTicket(ticket: string, deviceId: string, now: Date): { employeeId: string; pinId: string } {
  const [payload, signature, extra] = ticket.split('.');
  if (!payload || !signature || extra !== undefined) throw ticketExpired();
  const expected = Buffer.from(sign(payload), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw ticketExpired();
  let parsed: { d?: unknown; e?: unknown; p?: unknown; u?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as typeof parsed;
  } catch {
    throw ticketExpired();
  }
  if (
    parsed.d !== deviceId ||
    typeof parsed.e !== 'string' ||
    typeof parsed.p !== 'string' ||
    typeof parsed.u !== 'number' ||
    parsed.u < now.getTime()
  )
    throw ticketExpired();
  return { employeeId: parsed.e, pinId: parsed.p };
}

/**
 * The offline check's work factor: about a quarter of a second on a reception phone's browser (WebCrypto PBKDF2,
 * SHA-256). A security parameter, not a business value; changing it makes every phone's list wait for new values.
 */
export const OFFLINE_ITERATIONS = 100_000;
const derive = promisify(pbkdf2);

/** The salt of one phone's offline check values (32 bytes). */
export const offlineSalt = (deviceId: string): Buffer =>
  createHmac('sha256', pepper()).update(`kiosk-offline-salt:${deviceId}`, 'utf8').digest();

/** A PIN's offline check value for one phone, as the phone works it out for a typed PIN. */
export async function offlineVerifier(deviceId: string, pin: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await derive(pin, offlineSalt(deviceId), OFFLINE_ITERATIONS, 32, 'sha256'));
}
