'use client';
// Build step 6, part 4, slice 4d (T-25, T-26): the reception phone's offline side. It keeps the offline list fresh
// (after each PIN typed online and every 15 minutes, only with no press kept, so a list never counts a kept press
// twice), sends the kept presses when the network is back (the same sending again until the server answered it, X-19),
// and checks a PIN against the list while there is no network. Whether the phone is offline is what the browser says
// and what the last call found.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { newId } from '@/lib/ids';
import {
  type ClockAction,
  type ClockState,
  countFailure,
  type KeptList,
  keptFor,
  listUsable,
  type OfflineList,
  type OfflinePerson,
  personOfPin,
  stateAfter,
} from '@/lib/kiosk-offline';

const LIST_EVERY_MS = 15 * 60_000;
const RETRY_EVERY_MS = 30_000;

/** No answer from the portal: the network is down, or a proxy in front answers for a server it cannot reach. */
export const unreachable = (error: unknown): boolean =>
  !(error instanceof ApiError) || (error.code === 'INTERNAL_ERROR' && error.status >= 502);

export type PinCheck =
  | { kind: 'person'; person: OfflinePerson; state: ClockState; sinceAt: string | null }
  | { kind: 'wrong' }
  | { kind: 'paused'; until: number }
  | { kind: 'too-old'; since: number }
  | { kind: 'no-list' };

/** A round's end: everything sent, no network, or presses still kept for another reason. */
type Outcome = 'sent' | 'unreachable' | 'held';

interface SyncAnswer {
  events: { clientEventId: string; outcome: 'APPLIED' | 'CONFLICT'; code: string | null }[];
}

export function useKioskOffline(deviceId: string) {
  const store = useMemo(() => keptFor(deviceId), [deviceId]);
  const [offline, setOffline] = useState(false);
  const [list, setList] = useState<KeptList | null>(null);
  const [count, setCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const running = useRef<Promise<Outcome> | null>(null);

  const reload = useCallback(async () => {
    const kept = await store.read();
    setList(kept.list);
    setCount(kept.presses.length);
    return kept;
  }, [store]);

  /** "Not registered": the list and the kept presses go at once; the page then shows how to set the phone up. */
  const notRegistered = useCallback(async () => {
    await store.clear();
    window.location.reload();
  }, [store]);

  /** Sends what is kept, sending by sending, until nothing is kept. */
  const sync = useCallback(async (): Promise<Outcome> => {
    for (;;) {
      const batch = await store.batch(newId);
      if (!batch) return 'sent';
      setSyncing(true);
      try {
        await api<SyncAnswer>(`/kiosk/sync/${batch.id}`, {
          body: {
            sentAt: new Date(Math.max(Date.now(), Date.parse(batch.events.at(-1)?.deviceRecordedAt ?? ''))).toISOString(),
            events: batch.events,
          },
        });
        setOffline(false);
        // Applied or a conflict, the server has it: a conflict opened a correction for the hotel's management (T-26).
        setCount(await store.sent(batch.id));
      } catch (error) {
        if (unreachable(error)) {
          setOffline(true);
          return 'unreachable';
        }
        if (error instanceof ApiError && error.code === 'DEVICE_NOT_REGISTERED') {
          await notRegistered();
          return 'held';
        }
        // A sending the server can never take (it checks the order and the ids the phone keeps right): dropped, so the
        // presses after it are not held up. Anything else is tried again later.
        if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') setCount(await store.sent(batch.id));
        else return 'held';
      } finally {
        setSyncing(false);
      }
    }
  }, [store, notRegistered]);

  const refreshList = useCallback(async () => {
    if ((await store.read()).presses.length > 0) return void (await reload());
    try {
      const fresh = await api<OfflineList>('/kiosk/offline-list', { background: true });
      setOffline(false);
      await store.saveList(fresh, Date.now());
    } catch (error) {
      if (error instanceof ApiError && error.code === 'DEVICE_NOT_REGISTERED') return notRegistered();
      // No network: the list kept before stays (it is read below).
      if (unreachable(error)) setOffline(true);
      else {
        setOffline(false);
        // The buffer switched off (D-7) or the time clock switched off: no list on this phone.
        if (error instanceof ApiError && (error.code === 'INVALID_STATE' || error.code === 'MODULE_DISABLED')) await store.dropList();
      }
    }
    await reload();
  }, [store, reload, notRegistered]);

  /** Sends what is kept, then fetches the list; one round at a time. */
  const cycle = useCallback(() => {
    running.current ??= (async (): Promise<Outcome> => {
      try {
        const outcome = await sync();
        if (outcome === 'sent') await refreshList();
        else await reload();
        return outcome;
      } catch {
        // The phone's storage failed (private mode, full): the phone works online as before.
        return 'held';
      } finally {
        running.current = null;
      }
    })();
    return running.current;
  }, [sync, refreshList, reload]);

  useEffect(() => {
    // The first round reads what the phone keeps (its end reloads it), then sends and fetches.
    void cycle();
    const goOnline = () => void cycle();
    const goOffline = () => setOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    const fresh = setInterval(() => void cycle(), LIST_EVERY_MS);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      clearInterval(fresh);
    };
  }, [reload, cycle]);

  // While offline or with presses kept, the phone tries again every 30 seconds.
  useEffect(() => {
    if (!offline && count === 0) return undefined;
    const retry = setInterval(() => void cycle(), RETRY_EVERY_MS);
    return () => clearInterval(retry);
  }, [offline, count, cycle]);

  /** T-25 offline: the typed PIN against the list; a wrong one counts as online (T-5). */
  const checkPin = useCallback(
    async (pin: string): Promise<PinCheck> => {
      const kept = await reload();
      const now = Date.now();
      if (kept.failures?.pausedUntil && kept.failures.pausedUntil > now) return { kind: 'paused', until: kept.failures.pausedUntil };
      if (!kept.list) return { kind: 'no-list' };
      if (!listUsable(kept.list, now)) return { kind: 'too-old', since: kept.list.fetchedAt };
      const person = await personOfPin(kept.list.list, pin);
      if (!person) {
        const failures = countFailure(kept.failures, now, kept.list.list);
        await store.saveFailures(failures);
        return failures.pausedUntil ? { kind: 'paused', until: failures.pausedUntil } : { kind: 'wrong' };
      }
      return { kind: 'person', person, ...stateAfter(person, kept.presses) };
    },
    [store, reload],
  );

  /** Keeps a press taken offline; answers its moment (the phone's clock). */
  const keep = useCallback(
    async (person: OfflinePerson, action: ClockAction, clientEventId: string) => {
      const press = await store.keep({ clientEventId, employeeId: person.employeeId, pinId: person.pinId, action }, Date.now());
      setCount((n) => n + 1);
      return press.deviceRecordedAt;
    },
    [store],
  );

  return useMemo(
    () => ({ offline, setOffline, list, count, syncing, cycle, checkPin, keep }),
    [offline, list, count, syncing, cycle, checkPin, keep],
  );
}
