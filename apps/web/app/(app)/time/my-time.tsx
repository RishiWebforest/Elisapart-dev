'use client';
// EMP-04 Zeit & Status (frames 85:3535 desktop, 85:3974 phone, 85:4675 in pause, 85:4435 not in service, 85:4193 home
// office not in today's roster; T-7, T-12, T-13, T-29). Phone first. One card per open session (normally one): the
// live status, the time worked so far without pauses, since when and where, the matched shift, and the pause buttons.
// Work start and end only at the reception phone, home office excepted. Below it "Status setzen": out of house or a
// temporary status, only while in service (D-5). The page asks the server again every minute (D-20).
import type { MyHomeOffice, MySession, MyShift, MyTimeView } from '@elisapart/core';
import { Clock, DoorOpen, Hourglass, House, LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ListRow } from '@/components/admin/list-row';
import { PageHeader } from '@/components/admin/page-header';
import { LiveStatusDot, type DotStatus } from '@/components/time/live-status-dot';
import { StatusSheet, type StatusSheetKind } from '@/components/time/status-sheet';
import { useRefreshEvery } from '@/components/time/use-refresh';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatHoursTenths, formatTime, TIME_ZONE } from '@/lib/format';
import { newId } from '@/lib/ids';

/** The own phone's buttons (work start and end stay at reception, T-7). */
type Press = 'PAUSE_START' | 'PAUSE_END' | 'HOME_OFFICE_START' | 'HOME_OFFICE_END';
type Message = { tone: 'success' | 'danger'; text: string };
type Shiftish = { startAt: Date | string; endAt: Date | string; modelName: string | null };

const clock = (value: Date | string) => formatTime(new Date(value));

const REFUSALS: Partial<Record<string, string>> = {
  ALREADY_IN_PAUSE: 'error-already-in-pause',
  NO_PAUSE_OPEN: 'error-no-pause-open',
  NOT_IN_SERVICE: 'error-not-in-service',
  ALREADY_IN_SERVICE: 'error-already-in-service',
  HOME_OFFICE_NOT_AUTHORISED: 'error-home-office-not-authorised',
  NOT_ROSTERED_HOME_OFFICE: 'error-not-rostered-home-office',
  CLOCK_IN_REQUIRES_RECEPTION_DEVICE: 'start-and-end-of-work',
  MODULE_DISABLED: 'error-module-off',
  PERMISSION_DENIED: 'error-permission',
};
const RECORDED = {
  PAUSE_START: 'recorded-pause-start',
  PAUSE_END: 'recorded-pause-end',
  HOME_OFFICE_START: 'recorded-home-office-start',
  HOME_OFFICE_END: 'recorded-home-office-end',
} as const satisfies Record<Press, string>;

/** The dot of a status (T-29): a temporary status keeps the group it stands in. */
const dotOf = (session: Pick<MySession, 'status' | 'isHomeOffice'>): DotStatus =>
  (
    ({
      IN_SERVICE: 'in-service',
      PAUSE: 'pause',
      HOME_OFFICE: 'home-office',
      OUT_OF_HOUSE: 'out-of-house',
      TEMPORARY: session.isHomeOffice ? 'home-office' : 'in-service',
    }) as const
  )[session.status];

/** "Früh 06:30–14:30 · Rezeption": the shift model, the times and the department. */
const shiftText = (shift: Shiftish, department: string | null) =>
  [[shift.modelName, `${clock(shift.startAt)}–${clock(shift.endAt)}`].filter(Boolean).join(' '), department].filter(Boolean).join(' · ');

export function MyTime({ view, tabs }: { view: MyTimeView; tabs: ReactNode }) {
  useRefreshEvery();
  const t = useTranslations('time');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [sheet, setSheet] = useState<{ kind: StatusSheetKind; unitId: string; key: string } | null>(null);
  /** A press not yet answered: sent again with the same id, so it never counts twice (X-19). */
  const pending = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    if (message?.tone !== 'success') return undefined;
    const timer = setTimeout(() => setMessage(null), 10_000);
    return () => clearTimeout(timer);
  }, [message]);

  const at = new Date(view.at);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: TIME_ZONE }).format(at);
  // The hotel is named only for someone who clocks in more than one today.
  const named = new Set([...view.sessions, ...view.shiftsToday, ...view.homeOffice].map((item) => item.unitId)).size > 1;

  const failed = (error: unknown) => {
    if (!(error instanceof ApiError)) return setMessage({ tone: 'danger', text: t('error-no-connection') });
    return setMessage({ tone: 'danger', text: t((REFUSALS[error.code] ?? 'error-generic') as never) });
  };

  const press = async (unitId: string, action: Press) => {
    if (busy) return;
    const key = `${unitId}:${action}`;
    if (pending.current?.key !== key) pending.current = { key, id: newId() };
    const { id } = pending.current;
    setBusy(true);
    setMessage(null);
    try {
      const result = await api<{ at: string }>(`/time/actions/${id}`, { body: { unitId, action } });
      pending.current = null;
      setMessage({ tone: 'success', text: t(RECORDED[action], { time: clock(result.at) }) });
      router.refresh();
    } catch (error) {
      // A refusal used no id; without an answer the press may have arrived, so the same id goes again.
      if (error instanceof ApiError) pending.current = null;
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  const endStatus = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await api(`/time/status/${id}/end`, { method: 'POST' });
      setMessage({ tone: 'success', text: t('status-ended') });
      router.refresh();
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  // Not in service: today's next or running shift, if any.
  const nextShift: MyShift | undefined = view.shiftsToday.find((shift) => new Date(shift.endAt).getTime() > at.getTime());
  const homeOffice = view.homeOffice.filter((office) => office.reason !== 'IN_SERVICE');

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={tNav('time-status')} subtitle={t('now-line', { weekday, date: formatDate(at), time: formatTime(at) })} />
      {tabs}
      {message ? <Alert tone={message.tone} title={message.text} /> : null}

      {view.sessions.length === 0 ? (
        <section className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4" data-time-card="OFF">
          <LiveStatusDot status="off" label={t('not-in-service')} />
          <div className="flex flex-col gap-1">
            <p className="text-sm text-fg">{t('not-in-service')}</p>
            <p className="text-xs text-fg-muted">
              {nextShift ? t('planned-line', { shift: shiftText(nextShift, nextShift.department) }) : t('no-shift-today')}
              {nextShift && named ? ` · ${nextShift.unitName}` : ''}
            </p>
          </div>
          <Alert tone="neutral" title={t('pauses-and-status-only-while')}>
            {nextShift ? t('start-and-end-of-work') : t('starting-work-without-a-planned')}
          </Alert>
          <PauseButtons state="OFF" busy={busy} onPress={() => undefined} />
        </section>
      ) : (
        view.sessions.map((session) => (
          <SessionCard
            key={session.recordKey}
            session={session}
            named={named}
            busy={busy}
            onPress={(action) => void press(session.unitId, action)}
          />
        ))
      )}

      {homeOffice.map((office) => (
        <HomeOffice
          key={office.unitId}
          office={office}
          named={named}
          busy={busy}
          onStart={() => void press(office.unitId, 'HOME_OFFICE_START')}
        />
      ))}

      {view.mayStatus ? (
        <section aria-labelledby="set-status" className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 id="set-status" className="text-base font-semibold">
              {t('set-status')}
            </h2>
            <p className="text-sm text-fg-muted">{t('visible-to-colleagues-under-colleagues')}</p>
          </div>
          {view.sessions.length === 0 ? (
            <StatusRows disabled onSet={() => undefined} />
          ) : (
            view.sessions.map((session) => (
              <div key={session.recordKey} className="flex flex-col gap-3">
                {named ? <p className="text-sm font-medium">{session.unitName}</p> : null}
                {session.statusEntry ? (
                  <CurrentStatus entry={session.statusEntry} disabled={busy || !session.maySetStatus} onEnd={(id) => void endStatus(id)} />
                ) : null}
                <StatusRows
                  disabled={busy || !session.maySetStatus}
                  onSet={(kind) => setSheet({ kind, unitId: session.unitId, key: newId() })}
                />
              </div>
            ))
          )}
        </section>
      ) : null}

      {sheet ? (
        <StatusSheet
          key={sheet.key}
          kind={sheet.kind}
          unitId={sheet.unitId}
          title={sheet.kind === 'OUT_OF_HOUSE' ? t('out-of-house') : t('temporary-status')}
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            setMessage({ tone: 'success', text: t('status-set') });
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function SessionCard({
  session,
  named,
  busy,
  onPress,
}: {
  session: MySession;
  named: boolean;
  busy: boolean;
  onPress: (action: Press) => void;
}) {
  const t = useTranslations('time');
  const tLive = useTranslations('livestatus');
  const entry = session.statusEntry;
  const label =
    session.status === 'TEMPORARY'
      ? (entry?.label ?? '')
      : {
          IN_SERVICE: tLive('in-service'),
          PAUSE: tLive('pause'),
          HOME_OFFICE: tLive('home-office'),
          OUT_OF_HOUSE: t('out-of-house'),
        }[session.status];
  const start = clock(session.startAt);
  const where = session.where === 'RECEPTION' ? session.deviceName : null;
  const since =
    session.status === 'PAUSE'
      ? t('pause-since', { pause: clock(session.pauseSince ?? session.sinceAt), start })
      : entry
        ? t('status-since', { status: label, since: clock(entry.startsAt), start })
        : session.isHomeOffice
          ? t('home-office-since', { time: start })
          : where
            ? t('in-service-since-at', { time: start, where })
            : t('in-service-since', { time: start });
  const hours = formatHoursTenths(session.workedMinutes);
  return (
    <section className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4" data-time-card={session.status}>
      <div className="flex items-center justify-between gap-3">
        <LiveStatusDot status={dotOf(session)} label={label} />
        <span className="text-sm font-medium tabular-nums" title={t('worked-so-far')}>
          {t('hours', { hours })}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {named ? <p className="text-xs font-medium text-fg-muted">{session.unitName}</p> : null}
        <p className="text-sm text-fg">{since}</p>
        <p className="text-xs text-fg-muted">
          {session.shift ? t('planned-line', { shift: shiftText(session.shift, session.department) }) : t('no-shift-matched')}
        </p>
      </div>
      <PauseButtons state={session.status === 'PAUSE' ? 'PAUSE' : 'IN_SERVICE'} busy={busy} onPress={onPress} />
      {session.isHomeOffice ? (
        <Button variant="outline" size="large" className="w-full" disabled={busy} onClick={() => onPress('HOME_OFFICE_END')}>
          <LogOut aria-hidden />
          {t('end-home-office')}
        </Button>
      ) : (
        <p className="text-xs text-fg-muted">{t('start-and-end-of-work')}</p>
      )}
    </section>
  );
}

function PauseButtons({
  state,
  busy,
  onPress,
}: {
  state: 'OFF' | 'IN_SERVICE' | 'PAUSE';
  busy: boolean;
  onPress: (action: Press) => void;
}) {
  const t = useTranslations('time');
  // A button that does not apply now looks muted (frames 85:3974, 85:4675), not faded.
  const idle = 'disabled:bg-muted disabled:text-fg-subtle disabled:opacity-100';
  return (
    <div className="flex flex-col gap-2">
      <Button size="large" className={cn('w-full', idle)} disabled={busy || state !== 'IN_SERVICE'} onClick={() => onPress('PAUSE_START')}>
        <Clock aria-hidden />
        {t('start-pause')}
      </Button>
      <Button
        variant="secondary"
        size="large"
        className={cn('w-full', idle)}
        disabled={busy || state !== 'PAUSE'}
        onClick={() => onPress('PAUSE_END')}
      >
        <Clock aria-hidden />
        {t('end-pause')}
      </Button>
    </div>
  );
}

function HomeOffice({ office, named, busy, onStart }: { office: MyHomeOffice; named: boolean; busy: boolean; onStart: () => void }) {
  const t = useTranslations('time');
  const hotel = named ? ` · ${office.unitName}` : '';
  return (
    <section className="flex flex-col gap-3" data-home-office={office.reason ?? 'CAN_START'}>
      {office.canStart ? (
        office.shift ? (
          <p className="flex items-center gap-2 text-xs text-fg-muted">
            <House aria-hidden className="size-4 shrink-0" />
            {t('planned-line', { shift: shiftText(office.shift, office.shift.department) })}
            {hotel}
          </p>
        ) : null
      ) : (
        <Alert
          tone="warning"
          title={
            office.reason === 'TOO_EARLY' && office.from
              ? t('home-office-from', { time: clock(office.from) })
              : t('home-office-not-in-todays')
          }
        >
          {office.reason === 'TOO_EARLY' && office.shift
            ? t('home-office-starts-at', { start: clock(office.shift.startAt) })
            : t('home-office-no-shift-text')}
          {hotel}
        </Alert>
      )}
      <Button variant="outline" size="large" className="w-full" disabled={busy || !office.canStart} onClick={onStart}>
        <House aria-hidden />
        {t('start-in-home-office')}
      </Button>
    </section>
  );
}

function CurrentStatus({
  entry,
  disabled,
  onEnd,
}: {
  entry: NonNullable<MySession['statusEntry']>;
  disabled: boolean;
  onEnd: (id: string) => void;
}) {
  const t = useTranslations('time');
  const parts: string[] = [t('since-time', { time: clock(entry.startsAt) })];
  if (entry.kind === 'OUT_OF_HOUSE') {
    if (entry.expectedReturnAt) parts.push(t('back-around', { time: clock(entry.expectedReturnAt) }));
    if (entry.note) parts.push(t('quoted', { text: entry.note }));
    parts.push(t(entry.visibility === 'ALL_EMPLOYEES' ? 'visible-all' : 'visible-leadership'));
  } else if (entry.endsAt) parts.push(t('until-time', { time: clock(entry.endsAt) }));
  return (
    <ul className="flex flex-col gap-3">
      <ListRow
        icon={entry.kind === 'OUT_OF_HOUSE' ? <DoorOpen /> : <Hourglass />}
        title={t('current-status', { status: entry.kind === 'OUT_OF_HOUSE' ? t('out-of-house') : (entry.label ?? '') })}
        meta={parts.join(' · ')}
        data-current-status={entry.kind}
        action={
          <Button variant="ghost" size="small" disabled={disabled} onClick={() => onEnd(entry.id)}>
            {t('end-status')}
          </Button>
        }
      />
    </ul>
  );
}

function StatusRows({ disabled, onSet }: { disabled: boolean; onSet: (kind: StatusSheetKind) => void }) {
  const t = useTranslations('time');
  const rows = [
    { kind: 'OUT_OF_HOUSE', title: t('out-of-house'), meta: t('with-note-and-expected-return'), Icon: DoorOpen },
    { kind: 'TEMPORARY', title: t('temporary-status'), meta: t('with-end-time-returns-to'), Icon: Hourglass },
  ] as const;
  return (
    <ul className="flex flex-col gap-3">
      {rows.map(({ kind, title, meta, Icon }) => (
        <ListRow
          key={kind}
          icon={<Icon />}
          title={title}
          meta={meta}
          data-status-kind={kind}
          action={
            <Button
              variant="ghost"
              size="small"
              disabled={disabled}
              onClick={() => onSet(kind)}
              aria-label={t('set-named', { status: title })}
            >
              {t('set')}
            </Button>
          }
        />
      ))}
    </ul>
  );
}
