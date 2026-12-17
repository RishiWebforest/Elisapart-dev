'use client';
// KIO-01 PIN pad (frames 47:169 base, 47:296 wrong PIN, 47:470 PIN entry paused) and KIO-02 actions (82:2786 base,
// 82:2971 already in service, 82:3157 forgotten pause, 82:3356 late beyond tolerance, 82:3544 no shift planned).
// One screen on purpose: the ticket a right PIN gives is kept only here, in memory, never in the address or the
// phone's storage, and is dropped when the phone returns to its pad (T-28). "Set status" comes with part 2, the
// offline states with part 4.
import { Check, CircleCheck, Clock, Info, LogOut, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KioskFrame } from '@/components/kiosk/kiosk-frame';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatTime } from '@/lib/format';
import { newId } from '@/lib/ids';

type Action = 'WORK_START' | 'WORK_END' | 'PAUSE_START' | 'PAUSE_END';
type State = 'OFF' | 'IN_SERVICE' | 'PAUSE';

interface Device {
  hotel: string;
  name: string;
  idleReturnSeconds: number;
  pinLength: number;
}
interface Person {
  ticket: string;
  name: string;
  department: string | null;
  plannedShift: { startAt: string; endAt: string; department: string | null } | null;
  state: State;
  sinceAt: string | null;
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

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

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
  const [pin, setPin] = useState('');
  const [problem, setProblem] = useState<{ text: string; wrong?: boolean } | null>(null);
  const [pausedUntil, setPausedUntil] = useState<number | null>(null);
  const [person, setPerson] = useState<Person | null>(null);
  const [done, setDone] = useState<{ action: Action; result: Result } | null>(null);
  const [busy, setBusy] = useState(false);
  const [returnAt, setReturnAt] = useState<number | null>(null);
  /** The id of a press not yet answered: sent again unchanged, so a press is never counted twice (X-19). */
  const pending = useRef<{ action: Action; id: string } | null>(null);

  const pausedFor = useSecondsUntil(pausedUntil);
  const returnIn = useSecondsUntil(returnAt);
  const paused = pausedUntil !== null && pausedFor > 0;

  const toPad = useCallback((text?: string) => {
    setPerson(null);
    setDone(null);
    setPin('');
    setReturnAt(null);
    pending.current = null;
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
        default: {
          const refusal = STATE_REFUSALS[error.code];
          return setProblem({ text: refusal ? t(refusal) : t('something-went-wrong') });
        }
      }
    },
    [t, toPad],
  );

  const identify = useCallback(async () => {
    if (busy || paused || pin.length !== device.pinLength) return;
    setBusy(true);
    setProblem(null);
    try {
      const found = await api<Person>('/kiosk/identify', { body: { pin } });
      setPerson(found);
      setReturnAt(Date.now() + device.idleReturnSeconds * 1000);
    } catch (error) {
      failed(error);
    } finally {
      setPin('');
      setBusy(false);
    }
  }, [busy, paused, pin, device.pinLength, device.idleReturnSeconds, failed]);

  const press = useCallback(
    async (action: Action) => {
      if (!person || busy) return;
      setBusy(true);
      setProblem(null);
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
        // Without an answer the press may have arrived: the same id goes again. A refusal used no id.
        if (error instanceof ApiError) pending.current = null;
        failed(error);
      } finally {
        setBusy(false);
      }
    },
    [person, busy, device.idleReturnSeconds, failed],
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

  const frame = { hotel: device.hotel, terminal: t('terminal-name', { name: device.name }), footer: t('staff-only') };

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
        <p className={cn('min-h-5 text-center text-sm', problem && !paused ? 'text-status-danger-fg' : 'text-fg-muted')} aria-live="polite">
          {paused ? t('pin-paused', { seconds: pausedFor }) : problem ? problem.text : t('enter-pin', { count: device.pinLength })}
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
  const allowed = done ? [] : ALLOWED[person.state];
  const stateLabel = ({ OFF: 'state-off', IN_SERVICE: 'state-in-service', PAUSE: 'state-pause' } as const)[person.state];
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
        <span className="flex shrink-0 items-center gap-2 text-sm text-fg">
          <span
            aria-hidden
            className={cn(
              'size-2.5 rounded-full',
              person.state === 'IN_SERVICE' && 'bg-status-active-fg',
              person.state === 'PAUSE' && 'border-2 border-status-active-fg',
              person.state === 'OFF' && 'bg-fg-subtle',
            )}
          />
          {t(stateLabel)}
        </span>
      </div>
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

      {done ? (
        <>
          <div role="status" className="flex items-start gap-3 rounded-md border border-border bg-surface p-3 shadow-sm">
            <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-status-success-fg" />
            <div className="flex flex-1 flex-col">
              <p className="text-sm font-medium text-fg">{t(RECORDED[done.action], { time: formatTime(new Date(done.result.at)) })}</p>
              <p className="text-sm text-fg-muted">{t('reception-device-server-time')}</p>
            </div>
            <button type="button" onClick={() => toPad()} aria-label={t('back-to-pin')} className="rounded-sm p-1 text-fg hover:bg-muted">
              <X aria-hidden className="size-5" />
            </button>
          </div>
          {done.result.pauseClosed ? <Warning text={t('pause-end-was-missing')} /> : null}
          {done.action === 'WORK_START' && done.result.lateBeyondTolerance ? (
            <Warning text={t('minutes-after-planned-start', { count: done.result.lateMinutes })} />
          ) : null}
        </>
      ) : person.state !== 'OFF' && person.sinceAt ? (
        <Note
          title={t(person.state === 'PAUSE' ? 'in-pause-since' : 'in-service-since', { time: formatTime(new Date(person.sinceAt)) })}
          text={t(person.state === 'PAUSE' ? 'end-pause-or-work' : 'choose-pause-or-end-work')}
        />
      ) : !shift ? (
        <Note title={t('no-shift-in-the-roster')} text={t('starting-work-is-possible')} />
      ) : null}

      {problem ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {problem.text}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        {BUTTONS.map(({ action, label, Icon, tone }) => {
          const enabled = allowed.includes(action);
          return (
            <button
              key={action}
              type="button"
              disabled={!enabled || busy}
              onClick={() => void press(action)}
              className={cn(
                'flex w-full items-center justify-center gap-3 rounded-md py-4 text-lg font-semibold transition-opacity',
                enabled ? tone : 'bg-muted text-fg-subtle',
                busy && enabled && 'opacity-70',
              )}
            >
              <Icon aria-hidden className="size-6" />
              {t(label)}
            </button>
          );
        })}
      </div>
      <p className="text-center text-xs text-fg-muted" aria-live="off">
        {t('back-to-pin-in', { seconds: returnIn })}
      </p>
    </KioskFrame>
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
