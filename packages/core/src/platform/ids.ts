// UUID v7: time-ordered, so new rows land at the end of the index. The app also accepts v7 IDs made
// by the client (PUT /api/v1/<things>/:id), which makes a retried create safe.
import { v7, validate, version } from 'uuid';

export function newId(): string {
  return v7();
}

export function isUuidV7(value: string): boolean {
  return validate(value) && version(value) === 7;
}

/** Letters and digits that cannot be mistaken for each other when read aloud or typed (no 0/O, 1/I/L). */
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/**
 * A short reference a person can quote: a letter, a dash and five characters (`E-7K2M9` for an error,
 * `P-4HXQ2` for a problem report). Not unique by itself: the caller draws again while it is taken.
 */
export function shortReference(prefix: 'E' | 'P'): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return `${prefix}-${Array.from(bytes, (byte) => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length]).join('')}`;
}
