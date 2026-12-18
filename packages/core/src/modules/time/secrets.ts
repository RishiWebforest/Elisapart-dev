// Build step 6, part 1 (docs/plans/time-clock.md, decisions 3 and 13): the reception phone's secrets.
// - The device key: a random secret in an http-only cookie, made like a session token (`auth/crypto.ts`); only its
//   SHA-256 hash is stored (`kiosk_devices.token_hash`, a protected field).
// - A PIN's digest: HMAC-SHA-256 with the server secret `KIOSK_PIN_PEPPER` (never in the database); the key id is kept
//   with each PIN so the secret can be changed later.
// - The ticket a right PIN gives: the device, the person and an end time, signed with a key derived from the same
//   secret; valid until the phone returns to its PIN pad (T-28).
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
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
