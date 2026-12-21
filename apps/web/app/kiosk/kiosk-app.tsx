'use client';
// KIO-01 PIN pad (frames 47:169 base, 47:296 wrong PIN, 47:470 PIN entry paused) and KIO-02 actions (82:2786 base,
// 82:2971 already in service, 82:3157 forgotten pause, 82:3356 late beyond tolerance, 82:3544 no shift planned).
// One screen on purpose: the ticket a right PIN gives is kept only here, in memory, never in the address or the
// phone's storage, and is dropped when the phone returns to its pad (T-28). "Status setzen" (part 2, T-33, decision
// 4; no frame): quick choices without typing, "Außer Haus" with the return and who sees it, or a temporary status
// from the hotel's list with its end; one press, then back as after a button.
// Part 4, slice 4d (frames 151:26808 KIO-01 offline, 82:3722 KIO-02 captured offline; T-25, T-26): without a network
// the PIN is checked against the phone's offline list and a press is kept on the phone, shown as captured, not as final,
// and sent when the network is back (`use-offline.ts`). Offline there is no planned shift (the list holds names and
// states only, T-28) and no "Status setzen" (the sync takes the four buttons).
import {
  Check,
  CircleCheck,
  Clock,
  DoorOpen,
  Hourglass,
  Info,
  LogOut,
  TriangleAlert,
  User,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { initials } from '@/components/history/entry-text';
import { KioskFrame } from '@/components/kiosk/kiosk-frame';
import { LiveStatusDot } from '@/components/time/live-status-dot';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDateTime, formatTime } from '@/lib/format';
import { newId } from '@/lib/ids';
import { type OfflinePerson, stateAfter } from '@/lib/kiosk-offline';
import { startKiosk } from '@/lib/pwa';
import { unreachable, useKioskOffline } from './use-offline';

type Action = 'WORK_START' | 'WORK_END' | 'PAUSE_START' | 'PAUSE_END';
type State = 'OFF' | 'IN_SERVICE' | 'PAUSE';
type Visibility = 'LEADERSHIP_ONLY' | 'ALL_EMPLOYEES';
/** The step of "Status setzen": which status, then when it ends. */
type StatusStep = { step: 'choose' } | { step: 'out-of-house' } | { step: 'temporary'; labelValueId: string; label: string };

interface Device {
  /** The phone: what it keeps offline belongs to it alone. */
  id: string;
  hotel: string;
  name: string;
  idleReturnSeconds: number;
  pinLength: number;
  statusLabels: { id: string; label: string; labelEn: string | null }[];
}
interface Person {
  ticket: string;
  name: string;
  department: string | null;
  plannedShift: { startAt: string; endAt: string; department: string | null } | null;
  state: State;
  sinceAt: string | null;
  /** Found by the offline list (no ticket): a press is kept on the phone. */
  offline?: OfflinePerson;
}
interface Result {
  at: string;
  state: State;
  sinceAt: string | null;
  startAt: string;
  endAt: string | null;
  noShiftPlanned: boolean;
  lateMinutes: number;
  lateBeyondTolerance: boolean;
  pauseClosed: boolean;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'delete', '0', 'ok'] as const;
const STATE_REFUSALS: Partial<Record<string, 'already-in-service' | 'already-in-pause' | 'not-in-service' | 'no-pause-open'>> = {
  ALREADY_IN_SERVICE: 'already-in-service',
  ALREADY_IN_PAUSE: 'already-in-pause',
  NOT_IN_SERVICE: 'not-in-service',
  NO_PAUSE_OPEN: 'no-pause-open',
};
/** The buttons a state allows (T-8): work end also closes a pause still open (T-11). */
const ALLOWED: Record<State, readonly Action[]> = {
  OFF: ['WORK_START'],
  IN_SERVICE: ['WORK_END', 'PAUSE_START'],
  PAUSE: ['WORK_END', 'PAUSE_END'],
};
const BUTTONS: { action: Action; label: 'start-work' | 'end-work' | 'start-pause' | 'end-pause'; Icon: LucideIcon; tone: string }[] = [
  { action: 'WORK_START', label: 'start-work', Icon: Check, tone: 'bg-primary text-fg-on-action' },
  { action: 'WORK_END', label: 'end-work', Icon: LogOut, tone: 'bg-secondary text-fg-on-brand' },
  { action: 'PAUSE_START', label: 'start-pause', Icon: Clock, tone: 'border border-border-control bg-surface text-fg' },
  { action: 'PAUSE_END', label: 'end-pause', Icon: Clock, tone: 'border border-border-control bg-surface text-fg' },
];
const RECORDED: Record<Action, 'recorded-work-start' | 'recorded-work-end' | 'recorded-pause-start' | 'recorded-pause-end'> = {
  WORK_START: 'recorded-work-start',
  WORK_END: 'recorded-work-end',
  PAUSE_START: 'recorded-pause-start',
  PAUSE_END: 'recorded-pause-end',
};
const KEPT: Record<
  Action,
  'offline-recorded-work-start' | 'offline-recorded-work-end' | 'offline-recorded-pause-start' | 'offline-recorded-pause-end'
> = {
  WORK_START: 'offline-recorded-work-start',
  WORK_END: 'offline-recorded-work-end',
  PAUSE_START: 'offline-recorded-pause-start',
  PAUSE_END: 'offline-recorded-pause-end',
};
/** The quick choices of a return or an end, in minutes; null: open (no return named, no end). */
const IN_MINUTES = [30, 60, 120, null] as const;

/** Seconds left until a moment, counted by the second. */
function useSecondsUntil(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  // Before the screen paints: the last tick may be from long before (the pad keeps no countdown), which showed a few
  // seconds too many for a moment.
  useLayoutEffect(() => {
    if (until === null) return undefined;
    const tick = () => {
      const now = Date.now();
      setNow(now);
      return now;
    };
    tick();
    const timer = setInterval(() => {
      if (tick() >= until) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}

export function KioskApp({ device }: { device: Device }) {
  const t = useTranslations('kiosk');
  const locale = useLocale();
  const [pin, setPin] = useState('');
  const [problem, setProblem] = useState<{ text: string; wrong?: boolean } | null>(null);
  const [pausedUntil, setPausedUntil] = useState<number | null>(null);
  const [person, setPerson] = useState<Person | null>(null);
  const [done, setDone] = useState<{ action: Action; result: Result; kept?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [returnAt, setReturnAt] = useState<number | null>(null);
  const [status, setStatus] = useState<StatusStep | null>(null);
  const [visibility, setVisibility] = useState<Visibility>('LEADERSHIP_ONLY');
  const [statusDone, setStatusDone] = useState<{ text: string; detail: string } | null>(null);
  /** The id of a press not yet answered: sent again unchanged, so a press is never counted twice (X-19). */
  const pending = useRef<{ action: Action; id: string } | null>(null);
  /** The same for a status: the same choice again goes with the same id. */
  const pendingStatus = useRef<{ choice: string; id: string } | null>(null);
  /** A press whose answer the network lost: pressed again offline, it is kept under the same id (X-19). */
  const lostPress = useRef<{ action: Action; id: string } | null>(null);
  const side = useKioskOffline(device.id);

  // Part 4: the service worker keeps this page, so a reload without network opens the pad.
  useEffect(() => startKiosk(), []);

  const pausedFor = useSecondsUntil(pausedUntil);
  const returnIn = useSecondsUntil(returnAt);
  const paused = pausedUntil !== null && pausedFor > 0;

  const toPad = useCallback((text?: string) => {
    setPerson(null);
    setDone(null);
    setStatus(null);
    setStatusDone(null);
    setVisibility('LEADERSHIP_ONLY');
    setPin('');
    setReturnAt(null);
    pending.current = null;
    pendingStatus.current = null;
    setProblem(text ? { text } : null);
  }, []);

  // T-28: back to the pad after the phone's idle return.
  useEffect(() => {
    if (returnAt === null) return undefined;
    const timer = setTimeout(() => toPad(), Math.max(0, returnAt - Date.now()));
    return () => clearTimeout(timer);
  }, [returnAt, toPad]);

  const failed = useCallback(
    (error: unknown) => {
      if (!(error instanceof ApiError)) return setProblem({ text: t('no-connection') });
      switch (error.code) {
        case 'DEVICE_NOT_REGISTERED':
          // The phone was replaced or revoked: the page shows how to set it up again.
          window.location.reload();
          return undefined;
        case 'PIN_NOT_RECOGNISED':
          return setProblem({ text: t('pin-not-recognised'), wrong: true });
        case 'PIN_LOCKED': {
          // T-5: the pad waits until the moment the server names.
          const until = Date.parse(error.details[0]?.message ?? '');
          if (!Number.isFinite(until)) return setProblem({ text: t('something-went-wrong') });
          setPausedUntil(until);
          return setProblem(null);
        }
        case 'NOT_ASSIGNED_TO_HOTEL':
          return setProblem({ text: t('not-in-this-hotel') });
        case 'MODULE_DISABLED':
          return setProblem({ text: t('module-off') });
        case 'KIOSK_TICKET_EXPIRED':
          return toPad(t('pin-again'));
        case 'VALIDATION_ERROR':
          // Only "Status setzen" can be refused this way here: a status switched off since the page loaded.
          return setProblem({ text: t('status-not-available') });
        default: {
          const refusal = STATE_REFUSALS[error.code];
          return setProblem({ text: refusal ? t(refusal) : t('something-went-wrong') });
        }
      }
    },
    [t, toPad],
  );

  /** T-25 offline: the PIN against the phone's list. */
  const identifyOffline = useCallback(
    async (typed: string) => {
      const check = await side.checkPin(typed);
      switch (check.kind) {
        case 'person':
          setPerson({
            ticket: '',
            name: check.person.name,
            department: check.person.department,
            plannedShift: null,
            state: check.state,
            sinceAt: check.sinceAt,
            offline: check.person,
          });
          return setReturnAt(Date.now() + device.idleReturnSeconds * 1000);
        case 'wrong':
          return setProblem({ text: t('pin-not-recognised'), wrong: true });
        case 'paused':
          setPausedUntil(check.until);
          return setProblem(null);
        case 'too-old':
          return setProblem({ text: t('offline-list-too-old', { time: formatDateTime(new Date(check.since)) }) });
        default:
          return setProblem({ text: t('no-connection') });
      }
    },
    [side, device.idleReturnSeconds, t],
  );

  const identify = useCallback(async () => {
    if (busy || paused || pin.length !== device.pinLength) return;
    setBusy(true);
    setProblem(null);
    const typed = pin;
    try {
      // Presses kept on the phone go first, so the server answers the person's state with them.
      let local = side.offline || (side.count > 0 && (await side.cycle()) === 'unreachable');
      if (!local) {
        try {
          const found = await api<Person>('/kiosk/identify', { body: { pin: typed } });
          setPerson(found);
          setReturnAt(Date.now() + device.idleReturnSeconds * 1000);
          // Online again: the server's answer shows whether a lost press arrived.
          lostPress.current = null;
          // T-25: a PIN typed right online may have made its check value on this phone; the list picks it up.
          void side.cycle();
          return;
        } catch (error) {
          if (!unreachable(error)) return failed(error);
          side.setOffline(true);
          local = true;
        }
      }
      if (local) await identifyOffline(typed);
    } catch {
      setProblem({ text: t('something-went-wrong') });
    } finally {
      setPin('');
      setBusy(false);
    }
  }, [busy, paused, pin, device.pinLength, device.idleReturnSeconds, failed, side, identifyOffline, t]);

  /** T-25: a press without network is kept on the phone, under its own id, at the phone's time. */
  const keepPress = useCallback(
    async (action: Action, offline: OfflinePerson) => {
      const id = lostPress.current?.action === action ? lostPress.current.id : newId();
      lostPress.current = null;
      const at = await side.keep(offline, action, id);
      const after = stateAfter({ ...offline, state: person?.state ?? offline.state, sinceAt: person?.sinceAt ?? null }, [
        { clientEventId: id, employeeId: offline.employeeId, pinId: offline.pinId, action, deviceRecordedAt: at },
      ]);
      setDone({
        action,
        kept: true,
        result: {
          at,
          ...after,
          startAt: at,
          endAt: null,
          noShiftPlanned: false,
          lateMinutes: 0,
          lateBeyondTolerance: false,
          pauseClosed: false,
        },
      });
      setPerson((current) => (current ? { ...current, ...after } : current));
      setReturnAt(Date.now() + device.idleReturnSeconds * 1000);
    },
    [side, person, device.idleReturnSeconds],
  );

  const press = useCallback(
    async (action: Action) => {
      if (!person || busy) return;
      setBusy(true);
      setProblem(null);
      if (person.offline) {
        try {
          await keepPress(action, person.offline);
        } catch {
          setProblem({ text: t('something-went-wrong') });
        } finally {
          setBusy(false);
        }
        return;
      }
      if (pending.current?.action !== action) pending.current = { action, id: newId() };
      const { id } = pending.current;
      try {
        const result = await api<Result>(`/kiosk/actions/${id}`, {
          body: { ticket: person.ticket, action, deviceRecordedAt: new Date().toISOString() },
        });
        pending.current = null;
        setDone({ action, result });
        setPerson({ ...person, state: result.state, sinceAt: result.sinceAt });
        setReturnAt(Date.now() + device.idleReturnSeconds * 1000);
      } catch (error) {
        if (unreachable(error) && side.list) {
          // The network went: the person types the PIN again and the press is kept on the phone, under the same id
          // (it may have arrived; the server then answers it as the press it has).
          lostPress.current = pending.current;
          side.setOffline(true);
          return toPad(t('connection-lost'));
        }
        // Without an answer the press may have arrived: the same id goes again. A refusal used no id.
        if (error instanceof ApiError) pending.current = null;
        failed(error);
      } finally {
        setBusy(false);
      }
    },
    [person, busy, device.idleReturnSeconds, failed, keepPress, side, toPad, t],
  );

  /** T-33: one status with its quick choice; then the phone shows what was set and returns to the pad. */
  const sendStatus = useCallback(
    async (minutes: number | null) => {
      if (!person || busy || !status || status.step === 'choose') return;
      const kind = status.step === 'out-of-house' ? 'OUT_OF_HOUSE' : 'TEMPORARY';
      const body =
        kind === 'OUT_OF_HOUSE'
          ? { ticket: person.ticket, kind, returnInMinutes: minutes, visibility }
          : { ticket: person.ticket, kind, labelValueId: status.step === 'temporary' ? status.labelValueId : null, endsInMinutes: minutes };
      const choice = JSON.stringify({ ...body, ticket: undefined });
      if (pendingStatus.current?.choice !== choice) pendingStatus.current = { choice, id: newId() };
      const { id } = pendingStatus.current;
      setBusy(true);
      setProblem(null);
      try {
        await api(`/kiosk/status/${id}`, { body });
        pendingStatus.current = null;
        const name = status.step === 'temporary' ? status.label : t('out-of-house');
        const until = minutes === null ? null : formatTime(new Date(Date.now() + minutes * 60_000));
        const detail = until
          ? t(kind === 'OUT_OF_HOUSE' ? 'back-around' : 'status-until', { time: until })
          : t(kind === 'OUT_OF_HOUSE' ? 'return-open' : 'no-end');
        setStatusDone({ text: t('status-set', { status: name }), detail });
        setStatus(null);
        setReturnAt(Date.now() + device.idleReturnSeconds * 1000);
      } catch (error) {
        if (error instanceof ApiError) pendingStatus.current = null;
        failed(error);
      } finally {
        setBusy(false);
      }
    },
    [person, busy, status, visibility, device.idleReturnSeconds, failed, t],
  );

  const key = useCallback(
    (value: (typeof KEYS)[number]) => {
      if (busy || paused) return;
      if (value === 'ok') return void identify();
      if (problem?.wrong) setProblem(null);
      if (value === 'delete') return setPin((current) => current.slice(0, -1));
      setPin((current) => (current.length < device.pinLength ? current + value : current));
      return undefined;
    },
    [busy, paused, identify, problem, device.pinLength],
  );

  // A keyboard on the phone (or a desk) types too.
  useEffect(() => {
    if (person) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (/^[0-9]$/.test(event.key)) key(event.key as (typeof KEYS)[number]);
      else if (event.key === 'Backspace') key('delete');
      else if (event.key === 'Enter') key('ok');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [person, key]);

  const bannerText = side.syncing
    ? t('offline-syncing', { count: side.count })
    : side.offline
      ? t(side.list ? 'offline-banner' : 'offline-banner-off')
      : side.count > 0
        ? t('offline-waiting', { count: side.count })
        : null;
  const banner = bannerText ? (
    <div role="status" className="flex items-center gap-2 border-b border-status-warning-fg bg-status-warning-bg px-4 py-2">
      <WifiOff aria-hidden className="size-4 shrink-0 text-status-warning-fg" />
      <p className="flex-1 text-sm font-medium text-status-warning-fg">{bannerText}</p>
    </div>
  ) : null;
  const frame = { hotel: device.hotel, terminal: t('terminal-name', { name: device.name }), footer: t('staff-only'), banner };

  if (!person)
    return (
      <KioskFrame {...frame} className="items-center justify-center gap-4 pt-8">
        <div className="flex gap-3" role="status" aria-label={t('digits-entered', { count: pin.length, total: device.pinLength })}>
          {Array.from({ length: device.pinLength }, (_, index) => (
            <span
              key={index}
              className={cn(
                'flex h-16 w-14 items-center justify-center rounded-md border',
                paused ? 'border-border bg-muted' : 'bg-surface',
                problem?.wrong ? 'border-status-danger-fg' : 'border-border-control',
              )}
            >
              {index < pin.length || (problem?.wrong && !pin) ? (
                <span className={cn('size-2.5 rounded-full', problem?.wrong ? 'bg-status-danger-fg' : 'bg-fg')} />
              ) : null}
            </span>
          ))}
        </div>
        <p
          className={cn(
            'min-h-5 text-center text-sm',
            problem && !paused
              ? 'text-status-danger-fg'
              : side.offline && side.list && !paused
                ? 'text-status-warning-fg'
                : 'text-fg-muted',
          )}
          aria-live="polite"
        >
          {paused
            ? t('pin-paused', { seconds: pausedFor })
            : problem
              ? problem.text
              : side.offline && side.list
                ? t('offline-pad')
                : t('enter-pin', { count: device.pinLength })}
        </p>
        <div className="grid grid-cols-3 gap-2">
          {KEYS.map((value) => (
            <button
              key={value}
              type="button"
              disabled={busy || paused || (value === 'ok' && pin.length !== device.pinLength)}
              onClick={() => key(value)}
              aria-label={value === 'delete' ? t('delete-digit') : undefined}
              className={cn(
                'flex h-14 w-[4.5rem] items-center justify-center rounded-md text-lg font-semibold transition-colors',
                value === 'ok'
                  ? 'bg-primary text-fg-on-action hover:bg-primary-hover disabled:opacity-40'
                  : 'border border-border-control bg-surface text-fg hover:bg-muted disabled:border-border disabled:text-fg-subtle',
              )}
            >
              {value === 'delete' ? '⌫' : value === 'ok' ? t('ok') : value}
            </button>
          ))}
        </div>
      </KioskFrame>
    );

  const shift = person.plannedShift;
  // After one press or one status the phone only shows what was done, then returns to the pad.
  const finished = done !== null || statusDone !== null;
  const allowed = finished ? [] : ALLOWED[person.state];
  const stateLabel = ({ OFF: 'state-off', IN_SERVICE: 'state-in-service', PAUSE: 'state-pause' } as const)[person.state];
  const dot = ({ OFF: 'off', IN_SERVICE: 'in-service', PAUSE: 'pause' } as const)[person.state];
  const labelOf = (value: Device['statusLabels'][number]) => (locale === 'en' && value.labelEn ? value.labelEn : value.label);
  const big = 'flex w-full items-center justify-center gap-3 rounded-md py-4 text-lg font-semibold transition-opacity';
  const outline = 'border border-border-control bg-surface text-fg';
  const choiceLabel = (minutes: number | null) =>
    minutes === null
      ? t(status?.step === 'out-of-house' ? 'return-open' : 'no-end')
      : t(({ 30: 'in-30-minutes', 60: 'in-1-hour', 120: 'in-2-hours' } as const)[minutes as 30 | 60 | 120]);
  return (
    <KioskFrame {...frame} className="gap-2">
      <div className="flex items-center gap-3 py-6">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-sm font-medium text-fg-brand">
          {initials(person.name)}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="truncate text-sm font-medium text-fg">{person.name}</p>
          {person.department ? <p className="truncate text-xs text-fg-muted">{person.department}</p> : null}
        </div>
        <LiveStatusDot status={dot} label={t(stateLabel)} />
      </div>
      {person.offline ? null : (
        <p className="text-sm text-fg-muted">
          {shift
            ? shift.department
              ? t('planned-shift-in', {
                  start: formatTime(new Date(shift.startAt)),
                  end: formatTime(new Date(shift.endAt)),
                  department: shift.department,
                })
              : t('planned-shift', { start: formatTime(new Date(shift.startAt)), end: formatTime(new Date(shift.endAt)) })
            : t('no-shift-planned-today')}
        </p>
      )}

      {status ? null : done ? (
        <>
          <Done
            title={t((done.kept ? KEPT : RECORDED)[done.action], { time: formatTime(new Date(done.result.at)) })}
            text={t(done.kept ? 'device-time-will-be-synchronised' : 'reception-device-server-time')}
            closeLabel={t('back-to-pin')}
            onClose={() => toPad()}
          />
          {done.result.pauseClosed ? <Warning text={t('pause-end-was-missing')} /> : null}
          {done.action === 'WORK_START' && done.result.lateBeyondTolerance ? (
            <Warning text={t('minutes-after-planned-start', { count: done.result.lateMinutes })} />
          ) : null}
        </>
      ) : statusDone ? (
        <Done title={statusDone.text} text={statusDone.detail} closeLabel={t('back-to-pin')} onClose={() => toPad()} />
      ) : person.state !== 'OFF' && person.sinceAt ? (
        <Note
          title={t(person.state === 'PAUSE' ? 'in-pause-since' : 'in-service-since', { time: formatTime(new Date(person.sinceAt)) })}
          text={t(person.state === 'PAUSE' ? 'end-pause-or-work' : 'choose-pause-or-end-work')}
        />
      ) : !shift && !person.offline ? (
        <Note title={t('no-shift-in-the-roster')} text={t('starting-work-is-possible')} />
      ) : null}

      {problem ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {problem.text}
        </p>
      ) : null}

      {status?.step === 'choose' ? (
        <div className="flex flex-col gap-2" data-kiosk-status="choose">
          <Note title={t('set-status')} text={t('status-choose-hint')} />
          <button type="button" disabled={busy} onClick={() => setStatus({ step: 'out-of-house' })} className={cn(big, outline)}>
            <DoorOpen aria-hidden className="size-6" />
            {t('out-of-house')}
          </button>
          {device.statusLabels.map((value) => (
            <button
              key={value.id}
              type="button"
              disabled={busy}
              onClick={() => setStatus({ step: 'temporary', labelValueId: value.id, label: labelOf(value) })}
              className={cn(big, outline)}
            >
              <Hourglass aria-hidden className="size-6" />
              {labelOf(value)}
            </button>
          ))}
          <button type="button" onClick={() => setStatus(null)} className={cn(big, 'text-fg hover:bg-muted')}>
            {t('back')}
          </button>
        </div>
      ) : status ? (
        <div className="flex flex-col gap-2" data-kiosk-status={status.step}>
          <Note
            title={status.step === 'out-of-house' ? t('out-of-house') : status.label}
            text={t(status.step === 'out-of-house' ? 'back-in' : 'ends-in')}
          />
          {status.step === 'out-of-house' ? (
            <p id="kiosk-return-visible-to" className="text-sm font-medium text-fg">
              {t('return-visible-to')}
            </p>
          ) : null}
          {status.step === 'out-of-house' ? (
            <div role="radiogroup" aria-labelledby="kiosk-return-visible-to" className="grid grid-cols-2 gap-2">
              {(['LEADERSHIP_ONLY', 'ALL_EMPLOYEES'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={visibility === value}
                  onClick={() => setVisibility(value)}
                  className={cn(
                    'rounded-md border px-3 py-3 text-sm font-medium',
                    visibility === value ? 'border-secondary bg-secondary text-fg-on-brand' : 'border-border-control bg-surface text-fg',
                  )}
                >
                  {t(value === 'ALL_EMPLOYEES' ? 'visible-all' : 'visible-leadership')}
                </button>
              ))}
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            {IN_MINUTES.map((minutes) => (
              <button
                key={String(minutes)}
                type="button"
                disabled={busy}
                onClick={() => void sendStatus(minutes)}
                className={cn(big, 'bg-primary text-fg-on-action', busy && 'opacity-70')}
              >
                {choiceLabel(minutes)}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setStatus({ step: 'choose' })} className={cn(big, 'text-fg hover:bg-muted')}>
            {t('back')}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {BUTTONS.map(({ action, label, Icon, tone }) => {
            const enabled = allowed.includes(action);
            return (
              <button
                key={action}
                type="button"
                disabled={!enabled || busy}
                onClick={() => void press(action)}
                className={cn(big, enabled ? tone : 'bg-muted text-fg-subtle', busy && enabled && 'opacity-70')}
              >
                <Icon aria-hidden className="size-6" />
                {t(label)}
              </button>
            );
          })}
          {/* T-33: a status only while in service (a pause counts), and before anything else was done. */}
          <button
            type="button"
            disabled={finished || person.state === 'OFF' || busy || Boolean(person.offline)}
            onClick={() => {
              setProblem(null);
              setStatus({ step: 'choose' });
            }}
            className={cn(big, !finished && person.state !== 'OFF' && !person.offline ? outline : 'bg-muted text-fg-subtle')}
          >
            <User aria-hidden className="size-6" />
            {t('set-status')}
          </button>
        </div>
      )}
      <p className="text-center text-xs text-fg-muted" aria-live="off">
        {t('back-to-pin-in', { seconds: returnIn })}
      </p>
    </KioskFrame>
  );
}

function Done({ title, text, closeLabel, onClose }: { title: string; text: string; closeLabel: string; onClose: () => void }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border border-border bg-surface p-3 shadow-sm">
      <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-status-success-fg" />
      <div className="flex flex-1 flex-col">
        <p className="text-sm font-medium text-fg">{title}</p>
        <p className="text-sm text-fg-muted">{text}</p>
      </div>
      <button type="button" onClick={onClose} aria-label={closeLabel} className="rounded-sm p-1 text-fg hover:bg-muted">
        <X aria-hidden className="size-5" />
      </button>
    </div>
  );
}

function Note({ title, text }: { title: string; text: string }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border border-border bg-surface p-3">
      <Info aria-hidden className="mt-0.5 size-5 shrink-0 text-fg" />
      <div className="flex flex-col">
        <p className="text-sm font-medium text-fg">{title}</p>
        <p className="text-sm text-fg-muted">{text}</p>
      </div>
    </div>
  );
}

function Warning({ text }: { text: string }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-md border border-status-warning-fg/40 bg-status-warning-bg p-3">
      <TriangleAlert aria-hidden className="size-5 shrink-0 text-status-warning-fg" />
      <p className="text-sm font-medium text-status-warning-fg">{text}</p>
    </div>
  );
}
