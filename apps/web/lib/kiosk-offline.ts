// Build step 6, part 4, slice 4d (T-25, T-26, T-28, D-4, D-5): the reception phone's offline list and its kept
// presses, in the phone's IndexedDB through this small wrapper (no package). Nothing else of the portal is kept on a
// device. The list holds names, departments, states and each PIN's check value made for this phone; never times of
// other days. Everything is dropped when the phone hears "not registered" or belongs to another phone.
//
// The pure parts (the PIN check, the state after the kept presses, the wrong-PIN count) are exported for the tests.

export type ClockAction = 'WORK_START' | 'WORK_END' | 'PAUSE_START' | 'PAUSE_END';
export type ClockState = 'OFF' | 'IN_SERVICE' | 'PAUSE';

/** `GET /kiosk/offline-list` as it comes over the wire. */
export interface OfflineList {
  generatedAt: string;
  salt: string;
  iterations: number;
  maxAgeHours: number;
  pinLength: number;
  maxPinFailures: number;
  pinPauseSeconds: number;
  pinFailWindowMinutes: number;
  people: OfflinePerson[];
}
export interface OfflinePerson {
  employeeId: string;
  pinId: string;
  name: string;
  department: string | null;
  verifier: string;
  state: ClockState;
  sinceAt: string | null;
}

/** The list as kept: for which phone, and when it arrived by the phone's clock (its age is counted on the phone). */
export interface KeptList {
  deviceId: string;
  fetchedAt: number;
  list: OfflineList;
}
/** One press kept offline, as `POST /kiosk/sync/:id` takes it. */
export interface KeptPress {
  clientEventId: string;
  employeeId: string;
  pinId: string;
  action: ClockAction;
  deviceRecordedAt: string;
}
/** The sending under way: the same id with the same presses until the server answered (X-19). */
export interface KeptBatch {
  id: string;
  events: KeptPress[];
}
/** T-5 offline: wrong PINs counted from the first within the window; the pad's pause. */
export interface Failures {
  count: number;
  from: number;
  pausedUntil: number | null;
}

interface Kept {
  deviceId: string;
  list: KeptList | null;
  presses: KeptPress[];
  batch: KeptBatch | null;
  failures: Failures | null;
}

// ---- the pure parts ----

const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};
const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** D-4: the typed PIN's check value, worked out as the portal does (PBKDF2-SHA-256 with the phone's salt, 32 bytes). */
export async function verifierOf(pin: string, salt: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64Url(salt), iterations }, key, 256);
  return toBase64Url(new Uint8Array(bits));
}

/** The person whose check value the typed PIN matches, or null. */
export async function personOfPin(list: OfflineList, pin: string): Promise<OfflinePerson | null> {
  if (pin.length !== list.pinLength) return null;
  const value = await verifierOf(pin, list.salt, list.iterations);
  return list.people.find((person) => person.verifier === value) ?? null;
}

/** T-25: a list older than `time.offline.maxAgeHours` takes no more PINs. */
export const listUsable = (kept: KeptList | null, now: number): boolean =>
  kept !== null && now - kept.fetchedAt < kept.list.maxAgeHours * 3_600_000;

/** The person's state after the presses this phone kept for them (the list is fetched only with none kept). */
export function stateAfter(person: OfflinePerson, presses: readonly KeptPress[]): { state: ClockState; sinceAt: string | null } {
  let state = person.state;
  let sinceAt = person.sinceAt;
  // Since when in service: the list names the pause's start while in pause; then the pause end stands in for it.
  let serviceSince = person.state === 'IN_SERVICE' ? person.sinceAt : null;
  for (const press of presses) {
    if (press.employeeId !== person.employeeId) continue;
    const at = press.deviceRecordedAt;
    if (press.action === 'WORK_START') [state, sinceAt, serviceSince] = ['IN_SERVICE', at, at];
    else if (press.action === 'PAUSE_START') [state, sinceAt] = ['PAUSE', at];
    else if (press.action === 'PAUSE_END') [state, sinceAt] = ['IN_SERVICE', serviceSince ?? at];
    else [state, sinceAt, serviceSince] = ['OFF', null, null];
  }
  return { state, sinceAt };
}

/** T-5 offline, as online: a right PIN in between does not reset the count; at the limit the pad pauses. */
export function countFailure(
  failures: Failures | null,
  now: number,
  settings: Pick<OfflineList, 'maxPinFailures' | 'pinPauseSeconds' | 'pinFailWindowMinutes'>,
): Failures {
  const fresh = !failures || now - failures.from > settings.pinFailWindowMinutes * 60_000;
  const count = fresh ? 1 : failures.count + 1;
  const from = fresh ? now : failures.from;
  if (count >= settings.maxPinFailures) return { count: 0, from: now, pausedUntil: now + settings.pinPauseSeconds * 1000 };
  return { count, from, pausedUntil: null };
}

/** A kept press's moment: never before the press kept before it (the server takes them in the order pressed). */
export const pressMoment = (presses: readonly KeptPress[], now: number): string => {
  const last = presses.at(-1);
  return new Date(last ? Math.max(now, Date.parse(last.deviceRecordedAt)) : now).toISOString();
};

// ---- the storage ----

const DB = 'elisapart-kiosk';
const STORE = 'kept';
const KEY = 'phone';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB'));
  });
}

/** Reads and changes what the phone keeps in one transaction; another phone's leftovers count as nothing. */
async function change<T>(deviceId: string, fn: (kept: Kept) => { next: Kept | null; result: T }): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      let result: T;
      const read = store.get(KEY);
      read.onsuccess = () => {
        const stored = read.result as Kept | undefined;
        const kept: Kept =
          stored && stored.deviceId === deviceId ? stored : { deviceId, list: null, presses: [], batch: null, failures: null };
        const outcome = fn(kept);
        result = outcome.result;
        if (outcome.next) store.put(outcome.next, KEY);
        else store.delete(KEY);
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB'));
    });
  } finally {
    db.close();
  }
}

/** The phone's storage for one phone. */
export function keptFor(deviceId: string) {
  const read = () => change(deviceId, (kept) => ({ next: kept, result: kept }));
  return {
    read,
    saveList: (list: OfflineList, fetchedAt: number) =>
      change(deviceId, (kept) => ({ next: { ...kept, list: { deviceId, fetchedAt, list } }, result: undefined })),
    dropList: () => change(deviceId, (kept) => ({ next: { ...kept, list: null }, result: undefined })),
    /** Keeps a press; its moment never before the press kept before it. Answers the press as kept. */
    keep: (press: Omit<KeptPress, 'deviceRecordedAt'>, now: number) =>
      change(deviceId, (kept) => {
        const entry = { ...press, deviceRecordedAt: pressMoment(kept.presses, now) };
        return { next: { ...kept, presses: [...kept.presses, entry] }, result: entry };
      }),
    /** The sending under way, or a new one of the first presses (at most 500); null with nothing kept. */
    batch: (newId: () => string) =>
      change(deviceId, (kept) => {
        if (kept.batch) return { next: kept, result: kept.batch };
        if (kept.presses.length === 0) return { next: kept, result: null };
        const batch = { id: newId(), events: kept.presses.slice(0, 500) };
        return { next: { ...kept, batch }, result: batch };
      }),
    /** The server answered the sending: its presses are no longer kept. */
    sent: (batchId: string) =>
      change(deviceId, (kept) => {
        if (kept.batch?.id !== batchId) return { next: kept, result: kept.presses.length };
        const ids = new Set(kept.batch.events.map((e) => e.clientEventId));
        const presses = kept.presses.filter((e) => !ids.has(e.clientEventId));
        return { next: { ...kept, presses, batch: null }, result: presses.length };
      }),
    saveFailures: (failures: Failures | null) => change(deviceId, (kept) => ({ next: { ...kept, failures }, result: undefined })),
    /** T-25: "not registered" drops the list and the kept presses at once. */
    clear: () => change(deviceId, () => ({ next: null, result: undefined })),
  };
}
export type KeptStore = ReturnType<typeof keptFor>;
