'use client';
// ADM-07 Live-Status (frames 187:16970 desktop, 187:17480 phone, 187:17982 missing clock-in, 187:18672 missing
// clock-out; T-30, decision 2). One hotel: everyone in service, everyone with a published shift today who has not
// clocked in yet ("Dienst ab 10:00"), and the missing clock-ins and clock-outs as warnings with the reminder's time.
// Four tiles now; "Krank" comes with step 7. "Anrufen" calls the number on
// the person's record, shown only to who may see that record. "Status manuell setzen" (T-14) picks a person in service
// and opens the status sheet of EMP-04 for them; "Dienst beenden (Zeitkorrektur)" (part 3) ends a session someone forgot
// to end (`end-session.tsx`). "Nur Abweichungen zeigen" keeps the rows with something to look at
// (plan row 19). The page asks the server again every minute while it is visible (D-20).
import type { BoardRow, LiveBoardView, SyncBatchesView } from '@elisapart/core';
import { ChevronRight, CircleCheck, Phone, UsersRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { Choices, checkClass, selectClass } from '@/components/admin/form';
import { KpiTile } from '@/components/admin/kpi-tile';
import { ListEmpty } from '@/components/admin/list-empty';
import { stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { FieldRow, Panel } from '@/components/admin/panel';
import { StatusSheet, type StatusSheetKind } from '@/components/time/status-sheet';
import { SyncNotice } from '@/components/time/sync-notice';
import { useRefreshEvery } from '@/components/time/use-refresh';
import { Alert } from '@/components/ui/alert';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { listLoader, PickerField } from '@/components/ui/picker';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatTime, TIME_ZONE } from '@/lib/format';
import { EndSessionSheet } from './end-session';

const clock = (value: Date | string) => formatTime(new Date(value));
/** Plan row 19: a missing start or end, lateness beyond tolerance, or a session without a planned shift. */
const deviates = (row: BoardRow) => row.state === 'MISSING_START' || row.missingEnd || row.lateBeyondTolerance || row.noShiftPlanned;
const inService = (row: BoardRow) => row.group !== null;

/** What a row shows: its badge, the "since · note" line and today's plan, in the reader's language. */
interface RowText {
  badge: { tone: BadgeTone; text: string };
  detail: string;
  planned: string;
}

export function LiveBoard({
  view,
  hotelName,
  hotels,
  tabs,
  review = null,
  recordsHref,
}: {
  view: LiveBoardView;
  hotelName: string;
  /** Slice 4c-4: the synchronised offline presses not looked at yet; null without the records' right. */
  review?: SyncBatchesView | null;
  /** ADM-08 for the same hotel ("Zeiterfassung öffnen"). */
  recordsHref?: string;
  /** With "All hotels" and more than one: the hotels to choose from. */
  hotels: { id: string; name: string }[];
  tabs: ReactNode;
}) {
  useRefreshEvery();
  const t = useTranslations('livestatus');
  const tTime = useTranslations('time');
  const router = useRouter();
  const locale = useLocale();
  const [onlyDeviations, setOnlyDeviations] = useState(false);
  const [open, setOpen] = useState<BoardRow | null>(null);
  const [manual, setManual] = useState(false);
  const [statusFor, setStatusFor] = useState<{ row: BoardRow; kind: StatusSheetKind } | null>(null);
  const [ending, setEnding] = useState<(BoardRow & { recordKey: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 10_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const textOf = (row: BoardRow): RowText => {
    const start = row.shift ? clock(row.shift.startAt) : '';
    let badge: RowText['badge'];
    if (row.missingEnd) badge = { tone: 'warning', text: t('no-clockout') };
    else if (row.state === 'PLANNED') badge = { tone: 'neutral', text: t('not-in-service') };
    else if (row.state === 'MISSING_START')
      badge = { tone: 'warning', text: row.remindedAt ? t('reminded', { time: clock(row.remindedAt) }) : t('no-clockin') };
    else if (row.state === 'PAUSE') badge = { tone: 'info', text: t('pause') };
    else if (row.state === 'HOME_OFFICE') badge = { tone: 'info', text: t('home-office') };
    else if (row.state === 'OUT_OF_HOUSE') badge = { tone: 'info', text: tTime('out-of-house') };
    else if (row.state === 'TEMPORARY') badge = { tone: 'info', text: row.label ?? t('in-service') };
    else badge = { tone: 'info', text: t('in-service') };

    const parts: string[] = [];
    if (row.state === 'PLANNED') parts.push(t('service-from', { time: start }));
    else if (row.state === 'MISSING_START') parts.push(t('planned-no-start', { time: start }));
    else if (row.sinceAt) parts.push(tTime('since-time', { time: clock(row.sinceAt) }));
    // Part 4 (frame 187:19362): "seit 06:32 · offline erfasst".
    if (row.capturedOffline) parts.push(t('captured-offline'));
    if (row.state === 'TEMPORARY' && row.endsAt) parts.push(tTime('until-time', { time: clock(row.endsAt) }));
    if (row.state === 'OUT_OF_HOUSE') {
      if (row.note) parts.push(row.note);
      if (row.expectedReturnAt) parts.push(tTime('back-around', { time: clock(row.expectedReturnAt) }));
      if (row.noteHidden) parts.push(tTime('details-leadership-only'));
      else if (row.visibility) parts.push(tTime(row.visibility === 'ALL_EMPLOYEES' ? 'visible-all' : 'visible-leadership'));
    }
    if (row.lateBeyondTolerance) parts.push(t('late', { minutes: row.lateMinutes }));
    if (row.missingEnd) parts.push(t('end-open'));

    const planned = row.shift
      ? [row.shift.modelName, `${clock(row.shift.startAt)}–${clock(row.shift.endAt)}`].filter(Boolean).join(' ')
      : row.noShiftPlanned
        ? t('no-shift-planned')
        : '–';
    return { badge, detail: parts.join(' · '), planned };
  };

  const shown = onlyDeviations ? view.rows.filter(deviates) : view.rows;
  const present = view.rows.filter(inService);
  const at = new Date(view.at);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: TIME_ZONE }).format(at);

  const endStatus = async (row: BoardRow) => {
    if (!row.statusId || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await api(`/admin/time/status/${row.statusId}/end`, { method: 'POST' });
      setOpen(null);
      setNotice(t('status-ended', { name: row.name }));
      router.refresh();
    } catch (error) {
      if (!(error instanceof ApiError)) setProblem(tTime('error-no-connection'));
      else setProblem(tTime(error.code === 'PERMISSION_DENIED' ? 'error-permission' : 'error-generic'));
    } finally {
      setBusy(false);
    }
  };

  const openRow = (row: BoardRow) => {
    setProblem(null);
    setOpen(row);
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { hotel: hotelName, weekday, date: formatDate(at), time: clock(at) })}
        actions={
          hotels.length > 1 ? (
            <select
              aria-label={tTime('hotel')}
              className={`${selectClass} md:w-56`}
              value={view.unitId}
              onChange={(event) => router.push(`/admin/time/live?hotel=${event.target.value}`)}
            >
              {hotels.map((hotel) => (
                <option key={hotel.id} value={hotel.id}>
                  {hotel.name}
                </option>
              ))}
            </select>
          ) : null
        }
      />
      {tabs}
      {review ? <SyncNotice review={review} recordsHref={recordsHref} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}

      {view.rows
        .filter((row) => row.state === 'MISSING_START' && row.shift)
        .map((row) => (
          <Alert
            key={`start-${row.employeeId}`}
            tone="warning"
            title={t('no-clockin-named', { name: row.name, time: clock(row.shift?.startAt ?? at) })}
          >
            {row.remindedAt ? (
              <p>
                {t('reminder-sent-start', {
                  name: row.name,
                  time: clock(row.remindedAt),
                  minutes: view.settings.missingStartMinutes,
                })}
              </p>
            ) : null}
            {row.phone ? <CallLink phone={row.phone} name={row.name} className="mt-2" /> : null}
          </Alert>
        ))}
      {view.rows
        .filter((row) => row.missingEnd && row.shift)
        .map((row) => (
          <Alert
            key={`end-${row.employeeId}`}
            tone="warning"
            title={t('no-clockout-named', { name: row.name, time: clock(row.shift?.endAt ?? at) })}
          >
            <p>
              {row.remindedAt
                ? `${t('reminder-sent-end', { time: clock(row.remindedAt), minutes: view.settings.missingEndMinutes })} `
                : null}
              {/* Review 10 D-2: the portal closes it at the planned end, once that end plus the reminder and the grace passed. */}
              {t('closes-at', {
                time: clock(
                  new Date(
                    new Date(row.shift?.endAt ?? at).getTime() +
                      (view.settings.missingEndMinutes + view.settings.closeGraceMinutes) * 60_000,
                  ),
                ),
              })}
            </p>
            {row.phone ? <CallLink phone={row.phone} name={row.name} className="mt-2" /> : null}
          </Alert>
        ))}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4" data-live-counts>
        <KpiTile label={t('in-service')} value={view.counts.IN_SERVICE} data-count="IN_SERVICE" />
        <KpiTile label={t('pause')} value={view.counts.PAUSE} data-count="PAUSE" />
        <KpiTile label={t('home-office')} value={view.counts.HOME_OFFICE} data-count="HOME_OFFICE" />
        <KpiTile label={tTime('out-of-house')} value={view.counts.OUT_OF_HOUSE} data-count="OUT_OF_HOUSE" />
      </div>

      <Panel>
        {view.rows.length === 0 ? <ListEmpty icon={UsersRound} title={t('nobody')} /> : null}
        {view.rows.length > 0 && shown.length === 0 ? (
          <ListEmpty
            icon={CircleCheck}
            title={t('no-deviations')}
            text={t('no-deviations-text')}
            action={
              <Button variant="outline" onClick={() => setOnlyDeviations(false)}>
                {t('show-all')}
              </Button>
            }
          />
        ) : null}
        <table className={cn('hidden w-full text-sm', shown.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('employee')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('department')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('since-note')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('status')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('planned-today')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const text = textOf(row);
              return (
                <ClickableRow key={row.employeeId} onOpen={() => openRow(row)}>
                  <td className="px-3 py-3" data-board-row={row.name}>
                    <button type="button" onClick={() => openRow(row)} className="text-start font-medium hover:underline">
                      {row.name}
                    </button>
                  </td>
                  <td className="px-3 py-3 text-fg-muted">{row.department ?? '–'}</td>
                  <td className="px-3 py-3 text-fg-muted">{text.detail}</td>
                  <td className="px-3 py-3">
                    <Badge tone={text.badge.tone}>{text.badge.text}</Badge>
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap text-fg-muted">{text.planned}</td>
                  <RowArrow />
                </ClickableRow>
              );
            })}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {shown.map((row) => {
            const text = textOf(row);
            return (
              <li key={row.employeeId} data-board-card={row.name}>
                <button
                  type="button"
                  onClick={() => openRow(row)}
                  className="flex w-full items-start gap-3 rounded-md border border-border px-4 py-3 text-start text-sm hover:bg-muted"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{row.name}</span>
                      <Badge tone={text.badge.tone}>{text.badge.text}</Badge>
                    </span>
                    <span className="text-xs text-fg-muted">{[row.department, text.detail, text.planned].filter(Boolean).join(' · ')}</span>
                  </span>
                  <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted rtl:rotate-180" />
                </button>
              </li>
            );
          })}
        </ul>
      </Panel>

      <div className="flex flex-wrap gap-2">
        {view.mayStatus && present.length > 0 ? (
          <Button variant="outline" onClick={() => setManual(true)}>
            {t('set-status-manually')}
          </Button>
        ) : null}
        {view.rows.length > 0 ? (
          <Button variant="ghost" aria-pressed={onlyDeviations} onClick={() => setOnlyDeviations((value) => !value)}>
            {onlyDeviations ? t('show-all') : t('show-deviations-only')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-fg-muted">
        {t('footnote', { start: view.settings.missingStartMinutes, end: view.settings.missingEndMinutes })}
      </p>

      {open ? (
        <RowSheet
          row={open}
          text={textOf(open)}
          mayStatus={view.mayStatus}
          mayEnd={view.mayEnd}
          onEndSession={(row) => {
            setOpen(null);
            setEnding(row);
          }}
          busy={busy}
          problem={problem}
          onClose={() => setOpen(null)}
          onSet={(kind) => {
            setOpen(null);
            setStatusFor({ row: open, kind });
          }}
          onEnd={() => void endStatus(open)}
        />
      ) : null}
      {manual ? (
        <ManualSheet
          people={present}
          onClose={() => setManual(false)}
          onContinue={(row, kind) => {
            setManual(false);
            setStatusFor({ row, kind });
          }}
        />
      ) : null}
      {ending ? (
        <EndSessionSheet
          row={ending}
          unitId={view.unitId}
          onClose={() => setEnding(null)}
          onDone={(message) => {
            setEnding(null);
            setNotice(message);
            router.refresh();
          }}
        />
      ) : null}
      {statusFor ? (
        <StatusSheet
          kind={statusFor.kind}
          unitId={view.unitId}
          employeeId={statusFor.row.employeeId}
          title={t('status-for', { name: statusFor.row.name })}
          onClose={() => setStatusFor(null)}
          onDone={() => {
            setNotice(t('status-set', { name: statusFor.row.name }));
            setStatusFor(null);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** "Anrufen": the number on the person's record (plan row 18). */
function CallLink({ phone, name, className }: { phone: string; name: string; className?: string }) {
  const t = useTranslations('livestatus');
  return (
    <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className={cn(buttonVariants({ variant: 'outline', size: 'small' }), className)}>
      <Phone aria-hidden />
      {t('call', { name })}
    </a>
  );
}

/** A row's details: its status, since when, today's plan; set or end a status (T-14) and call. */
function RowSheet({
  row,
  text,
  mayStatus,
  mayEnd,
  onEndSession,
  busy,
  problem,
  onClose,
  onSet,
  onEnd,
}: {
  row: BoardRow;
  text: RowText;
  mayStatus: boolean;
  mayEnd: boolean;
  onEndSession: (row: BoardRow & { recordKey: string }) => void;
  busy: boolean;
  problem: string | null;
  onClose: () => void;
  onSet: (kind: StatusSheetKind) => void;
  onEnd: () => void;
}) {
  const t = useTranslations('livestatus');
  const tCommon = useTranslations('common');
  return (
    <BottomSheet open onClose={onClose} title={row.name} subtitle={row.department ?? undefined} closeLabel={tCommon('close')}>
      <div className="flex flex-col gap-4" data-row-sheet={row.name}>
        <dl>
          <FieldRow label={t('status')}>
            <Badge tone={text.badge.tone}>{text.badge.text}</Badge>
          </FieldRow>
          {text.detail ? <FieldRow label={t('since-note')}>{text.detail}</FieldRow> : null}
          <FieldRow label={t('planned-today')}>{text.planned}</FieldRow>
        </dl>
        {problem ? <Alert tone="danger" title={problem} /> : null}
        {mayStatus && inService(row) ? (
          <div className="flex flex-col gap-2">
            <Button variant="outline" onClick={() => onSet('OUT_OF_HOUSE')}>
              {t('set-out-of-house')}
            </Button>
            <Button variant="outline" onClick={() => onSet('TEMPORARY')}>
              {t('set-temporary')}
            </Button>
            {row.statusId ? (
              <Button variant="ghost" disabled={busy} onClick={onEnd}>
                {t('end-status')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {mayStatus && !inService(row) ? <p className="text-sm text-fg-muted">{t('only-in-service')}</p> : null}
        {mayEnd && row.recordKey && inService(row) && !row.isMe ? (
          <Button variant="outline" onClick={() => onEndSession({ ...row, recordKey: row.recordKey as string })}>
            {t('end-session')}
          </Button>
        ) : null}
        {row.phone ? <CallLink phone={row.phone} name={row.name} /> : null}
      </div>
    </BottomSheet>
  );
}

/** "Status manuell setzen" (T-14): a person in service and the kind; then the status sheet for them. */
function ManualSheet({
  people,
  onClose,
  onContinue,
}: {
  people: BoardRow[];
  onClose: () => void;
  onContinue: (row: BoardRow, kind: StatusSheetKind) => void;
}) {
  const t = useTranslations('livestatus');
  const tTime = useTranslations('time');
  const tCommon = useTranslations('common');
  const formId = useId();
  const [person, setPerson] = useState<{ id: string; label: string } | null>(null);
  const [kind, setKind] = useState<StatusSheetKind>('OUT_OF_HOUSE');
  const [missing, setMissing] = useState(false);
  const load = useMemo(() => listLoader(people.map((row) => ({ id: row.employeeId, label: row.name, sub: row.department }))), [people]);
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={t('set-status-manually')}
      subtitle={t('only-in-service')}
      closeLabel={tCommon('close')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button type="submit" form={formId}>
            {t('continue')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const row = people.find((p) => p.employeeId === person?.id);
          setMissing(!row);
          if (row) onContinue(row, kind);
        }}
      >
        <Field label={t('person')} htmlFor={`${formId}-person`} error={missing ? t('person-required') : undefined}>
          <PickerField
            id={`${formId}-person`}
            value={person}
            onChange={(item) => setPerson(item ? { id: item.id, label: item.label } : null)}
            load={load}
            title={t('person')}
            invalid={missing}
          />
        </Field>
        <Choices legend={t('choose-kind')}>
          {(['OUT_OF_HOUSE', 'TEMPORARY'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input type="radio" name={`${formId}-kind`} className={checkClass} checked={kind === value} onChange={() => setKind(value)} />
              {tTime(value === 'OUT_OF_HOUSE' ? 'out-of-house' : 'temporary-status')}
            </label>
          ))}
        </Choices>
      </form>
    </BottomSheet>
  );
}
