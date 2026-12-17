'use client';
// EMP-08 Kollegen (frames 87:7508 desktop, 87:7883 phone, 87:8126 nobody in; T-15). The people in service in one
// hotel, grouped: Im Dienst, Pause, Home-Office, Außer Haus (a temporary status stays in its group and shows its
// label, T-29). People who are off are not listed; "Abwesend" with sick comes with step 7. The out-of-house note and
// return show only where the reader may see them; otherwise "details for management only". When nobody is in, the
// published roster's next shift today. The page asks the server again every minute (D-20).
import type { ColleaguesView, LiveGroup, LiveRow } from '@elisapart/core';
import { UsersRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { selectClass } from '@/components/admin/form';
import { initials } from '@/components/history/entry-text';
import { LiveStatusDot, type DotStatus } from '@/components/time/live-status-dot';
import { useRefreshEvery } from '@/components/time/use-refresh';
import { formatTime } from '@/lib/format';

const GROUPS: readonly LiveGroup[] = ['IN_SERVICE', 'PAUSE', 'HOME_OFFICE', 'OUT_OF_HOUSE'];
const HEADING = {
  IN_SERVICE: 'group-in-service',
  PAUSE: 'group-pause',
  HOME_OFFICE: 'group-home-office',
  OUT_OF_HOUSE: 'group-out-of-house',
} as const satisfies Record<LiveGroup, string>;
const clock = (value: Date | string) => formatTime(new Date(value));

export function Colleagues({
  view,
  hotelName,
  hotels,
  tabs,
}: {
  view: ColleaguesView;
  hotelName: string;
  /** With "All hotels" and more than one: the hotels to choose from. */
  hotels: { id: string; name: string }[];
  tabs: ReactNode;
}) {
  useRefreshEvery();
  const t = useTranslations('time');
  const tNav = useTranslations('nav');
  const router = useRouter();
  const next = view.nextShift;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={tNav('time-colleagues')}
        subtitle={t('colleagues-subtitle', { hotel: hotelName, time: clock(view.at) })}
        actions={
          hotels.length > 1 ? (
            <select
              aria-label={t('hotel')}
              className={`${selectClass} md:w-56`}
              value={view.unitId}
              onChange={(event) => router.push(`/time/colleagues?hotel=${event.target.value}`)}
            >
              {hotels.map((hotel) => (
                <option key={hotel.id} value={hotel.id}>
                  {hotel.name}
                </option>
              ))}
            </select>
          ) : undefined
        }
      />
      {tabs}
      {view.rows.length === 0 ? (
        <ListEmpty
          on="page"
          icon={UsersRound}
          title={t('nobody-in-service')}
          text={
            next
              ? next.department
                ? t('next-shift-in', { time: clock(next.startAt), name: next.name, department: next.department })
                : t('next-shift', { time: clock(next.startAt), name: next.name })
              : t('no-more-shifts-today')
          }
        />
      ) : (
        GROUPS.filter((group) => view.counts[group] > 0).map((group) => (
          <section key={group} aria-labelledby={`group-${group}`} className="flex flex-col gap-2" data-live-group={group}>
            <h2 id={`group-${group}`} className="text-base font-semibold">
              {t(HEADING[group], { count: view.counts[group] })}
            </h2>
            <ul className="flex flex-col gap-2">
              {view.rows
                .filter((row) => row.group === group)
                .map((row) => (
                  <Colleague key={row.employeeId} row={row} />
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function Colleague({ row }: { row: LiveRow }) {
  const t = useTranslations('time');
  const tLive = useTranslations('livestatus');
  const dot: DotStatus =
    row.status === 'TEMPORARY'
      ? row.group === 'HOME_OFFICE'
        ? 'home-office'
        : 'in-service'
      : ({ IN_SERVICE: 'in-service', PAUSE: 'pause', HOME_OFFICE: 'home-office', OUT_OF_HOUSE: 'out-of-house' } as const)[row.status];
  const label =
    row.status === 'TEMPORARY'
      ? (row.label ?? '')
      : {
          IN_SERVICE: tLive('in-service'),
          PAUSE: tLive('pause'),
          HOME_OFFICE: tLive('home-office'),
          OUT_OF_HOUSE: t('out-of-house'),
        }[row.status];
  const since = clock(row.sinceAt);
  const details: string[] = [];
  if (row.status === 'OUT_OF_HOUSE') {
    if (row.note) details.push(row.note);
    if (row.expectedReturnAt) details.push(t('back-at', { time: clock(row.expectedReturnAt) }));
    if (row.noteHidden) details.push(t('details-leadership-only'));
    if (details.length === 0) details.push(t('since-time', { time: since }));
  } else if (row.status === 'TEMPORARY' && row.endsAt) details.push(t('until-time', { time: clock(row.endsAt) }));
  else if (row.where === 'RECEPTION' && row.deviceName && row.status === 'IN_SERVICE')
    details.push(t('since-at', { time: since, where: row.deviceName }));
  else details.push(t('since-time', { time: since }));
  return (
    <li className="flex items-center gap-3 rounded-md border border-border bg-surface px-3 py-2" data-colleague={row.name}>
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-sm font-medium text-fg-brand"
      >
        {initials(row.name)}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="truncate text-sm font-medium text-fg">
          {row.name}
          {row.isMe ? <span className="font-normal text-fg-muted"> · {t('you')}</span> : null}
        </p>
        {row.department ? <p className="truncate text-xs text-fg-muted">{row.department}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col items-end gap-0.5 text-end">
        <LiveStatusDot status={dot} label={label} />
        <p className="text-xs text-fg-muted">{details.join(' · ')}</p>
      </div>
    </li>
  );
}
