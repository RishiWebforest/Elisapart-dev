'use client';
// SA-12 Interfaces (slice 2h part 2; IF-3 to IF-8, decisions D-1 to D-3, D-5). The interfaces with their
// state, their last success and how they run here; filters by status and, once a hotel has interfaces of
// its own, by hotel; a banner for an outage system administration was told about, for one that works
// again, and for manual mode. A row opens the detail: last check, last error, the service in the
// processor register, "Check now" and, for interfaces that can be off, the switches. The four built
// services are core services: no switch. A table on desktop, cards on the phone.
import type { InterfaceView } from '@elisapart/core';
import { Cable } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { selectClass } from '@/components/admin/form';
import { InterfaceTabs } from '@/components/admin/interface-tabs';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListToolbar, stickyHeadClass } from '@/components/admin/list-toolbar';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Switch } from '@/components/admin/switch';
import { AutomationUnavailable } from '@/components/errors/automation-unavailable';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDateTime, formatTime } from '@/lib/format';
import { textIn } from '@/lib/text-in';

type State = InterfaceView['state'];
const STATES: readonly State[] = ['ACTIVE', 'ERROR', 'UNKNOWN', 'MANUAL', 'INACTIVE'];
const TONES: Record<State, BadgeTone> = { ACTIVE: 'success', ERROR: 'danger', UNKNOWN: 'neutral', MANUAL: 'info', INACTIVE: 'neutral' };
/** How long "connection restored" stays on the page after the last failed check: a matter of display. */
const RESTORED_SHOWN_MS = 24 * 3_600_000;

export function InterfacesPage({
  interfaces,
  query,
  open,
  tabs,
  status,
  now,
}: {
  interfaces: InterfaceView[];
  query: { hotel: string | null; state: State | null };
  /** An interface to open at once (from an Info Board message). */
  open: string | null;
  tabs: { processors: boolean };
  /** May the reader open System status (the errors of the portal)? */
  status: boolean;
  now: string;
}) {
  const t = useTranslations('interfaces');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  // An Info Board message names the interface to open (the page is made anew when the address names another).
  const [detail, setDetail] = useState<InterfaceView | null>(() => (open ? (interfaces.find((entry) => entry.id === open) ?? null) : null));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<'ok' | 'failed' | null>(null);

  const name = (row: InterfaceView) => textIn(row.label, locale);
  const stateName = (state: State) =>
    state === 'ACTIVE'
      ? t('state-active')
      : state === 'ERROR'
        ? t('state-error')
        : state === 'UNKNOWN'
          ? t('state-unknown')
          : state === 'MANUAL'
            ? t('manual')
            : t('state-inactive');
  const runsAs = (value: string | null) => {
    switch (value) {
      case null:
        return '–';
      case 'memory':
        return t('runs-memory');
      case 'file':
        return t('runs-file');
      case 'log':
        return t('runs-log');
      case 'webpush':
        return t('runs-webpush');
      case 'local':
        return t('runs-local');
      case 'clamav':
        return t('runs-clamav');
      case 'none':
        return t('runs-none');
      default:
        return t('runs-other', { name: value });
    }
  };
  const when = (value: string | null) => (value ? formatDateTime(new Date(value)) : t('never'));
  const hotelOf = (row: InterfaceView) => row.unit?.shortName ?? t('group-wide');

  // The hotel filter appears once a hotel has an interface of its own; the group's services are every hotel's.
  const hotels = [...new Map(interfaces.flatMap((row) => (row.unit ? [[row.unit.id, row.unit.shortName] as const] : []))).entries()];
  const shown = interfaces
    .filter((row) => !query.hotel || row.unit === null || row.unit.id === query.hotel)
    .filter((row) => !query.state || row.state === query.state);
  const href = (change: Partial<{ hotel: string | null; state: State | null }>) => {
    const params = new URLSearchParams();
    const hotel = change.hotel === undefined ? query.hotel : change.hotel;
    const state = change.state === undefined ? query.state : change.state;
    if (hotel) params.set('hotel', hotel);
    if (state) params.set('state', state.toLowerCase());
    const suffix = params.toString();
    return suffix ? `/settings/interfaces?${suffix}` : '/settings/interfaces';
  };

  const outages = interfaces.filter((row) => row.state === 'ERROR' && row.outageSince);
  const restored = interfaces.filter(
    (row) =>
      row.state === 'ACTIVE' &&
      row.lastErrorAt !== null &&
      row.lastSuccessAt !== null &&
      row.lastSuccessAt > row.lastErrorAt &&
      new Date(now).getTime() - new Date(row.lastErrorAt).getTime() < RESTORED_SHOWN_MS,
  );
  const manual = interfaces.filter((row) => row.state === 'MANUAL');

  const openDetail = (row: InterfaceView) => {
    setProblem(null);
    setChecked(null);
    setDetail(row);
  };

  const say = (error: unknown) => {
    if (!(error instanceof ApiError)) return t('error');
    if (error.code === 'VERSION_CONFLICT') return t('error-conflict');
    if (error.code === 'PROCESSOR_NOT_DOCUMENTED') return t('error-not-documented');
    if (error.code === 'INTERFACE_CORE') return t('error-core');
    return t('error');
  };

  async function checkNow() {
    if (!detail) return;
    setBusy(true);
    setProblem(null);
    setChecked(null);
    try {
      const next = await api<InterfaceView>(`/interfaces/${detail.id}/check`, { method: 'POST', body: {} });
      setDetail(next);
      setChecked(next.state === 'ERROR' ? 'failed' : 'ok');
      router.refresh();
    } catch (error) {
      setProblem(say(error));
    } finally {
      setBusy(false);
    }
  }

  async function change(body: { active?: boolean; mode?: 'AUTOMATIC' | 'MANUAL' }) {
    if (!detail) return;
    setBusy(true);
    setProblem(null);
    setChecked(null);
    try {
      setDetail(await api<InterfaceView>(`/interfaces/${detail.id}`, { method: 'PATCH', body: { version: detail.version, ...body } }));
      router.refresh();
    } catch (error) {
      setProblem(say(error));
    } finally {
      setBusy(false);
    }
  }

  const badge = (row: InterfaceView) => <Badge tone={TONES[row.state]}>{stateName(row.state)}</Badge>;
  const processorState = (state: NonNullable<InterfaceView['processor']>['state']) =>
    state === 'DOCUMENTED' ? t('processor-documented') : state === 'RETIRED' ? t('processor-retired') : t('documentation-missing');

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={tNav('interfaces')} subtitle={t('subtitle')} />
      <InterfaceTabs current="/settings/interfaces" processors={tabs.processors} />

      {outages.map((row) => (
        <Alert key={row.id} tone="danger" title={t('outage-title', { name: name(row) })}>
          <span data-outage={row.key}>
            {t('outage-text', { time: formatDateTime(new Date(row.outageSince ?? row.lastErrorAt ?? now)) })}
          </span>
        </Alert>
      ))}
      {restored.map((row) => (
        <Alert key={row.id} tone="neutral" title={t('restored-title')}>
          <span data-restored={row.key}>
            {t('restored-text', {
              name: name(row),
              time: formatTime(new Date(row.lastSuccessAt ?? now)),
              failed: formatDateTime(new Date(row.lastErrorAt ?? now)),
            })}
          </span>
        </Alert>
      ))}
      {manual.map((row) => (
        <Alert key={row.id} tone="neutral" title={t('manual-mode')}>
          {t('manual-text', { name: name(row) })}
        </Alert>
      ))}

      <ListToolbar>
        <div className="flex flex-col gap-2 sm:flex-row">
          {hotels.length > 0 ? (
            <select
              aria-label={t('filter-hotel')}
              className={cn(selectClass, 'sm:w-56')}
              value={query.hotel ?? ''}
              onChange={(event) => router.push(href({ hotel: event.target.value || null }))}
            >
              <option value="">{t('all-hotels')}</option>
              {hotels.map(([id, shortName]) => (
                <option key={id} value={id}>
                  {shortName}
                </option>
              ))}
            </select>
          ) : null}
          <select
            aria-label={t('filter-state')}
            className={cn(selectClass, 'sm:w-56')}
            value={query.state ?? ''}
            onChange={(event) => router.push(href({ state: (event.target.value as State) || null }))}
          >
            <option value="">{t('all-states')}</option>
            {STATES.map((state) => (
              <option key={state} value={state}>
                {stateName(state)}
              </option>
            ))}
          </select>
        </div>
      </ListToolbar>

      <Panel title={tNav('interfaces')}>
        {shown.length === 0 ? <ListEmpty icon={Cable} title={t('empty')} /> : null}
        <table className={cn('hidden w-full text-sm', shown.length > 0 && 'md:table')}>
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t('interface')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-hotel')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-purpose')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-last-success')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-status')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-runs-as')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <ClickableRow key={row.id} onOpen={() => openDetail(row)}>
                <td className="px-3 py-3" data-interface={row.key}>
                  <button type="button" onClick={() => openDetail(row)} className="text-start font-medium text-fg-brand hover:underline">
                    {name(row)}
                  </button>
                </td>
                <td className="px-3 py-3">{hotelOf(row)}</td>
                <td className="px-3 py-3 text-fg-muted">{textIn(row.purpose, locale)}</td>
                <td className="px-3 py-3 whitespace-nowrap">{when(row.lastSuccessAt)}</td>
                <td className="px-3 py-3">{badge(row)}</td>
                <td className="px-3 py-3 text-fg-muted">{row.active ? runsAs(row.runsAs) : '–'}</td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 empty:hidden md:hidden">
          {shown.map((row) => (
            <li
              key={row.id}
              data-interface-card={row.key}
              className="flex items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {name(row)} · {hotelOf(row)}
                </p>
                <p className="text-xs text-fg-muted">
                  {when(row.lastSuccessAt)} · {stateName(row.state)}
                </p>
              </div>
              <Button size="small" variant="ghost" onClick={() => openDetail(row)}>
                {t('open')}
                <span className="sr-only">: {name(row)}</span>
              </Button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted">{t('footnote')}</p>
      </Panel>

      <Sheet
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail ? `${name(detail)} · ${hotelOf(detail)}` : ''}
        subtitle={detail ? textIn(detail.purpose, locale) : undefined}
        closeLabel={tCommon('close')}
        onSubmit={() => setDetail(null)}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            {detail?.may.check && detail.active && detail.mode === 'AUTOMATIC' ? (
              <Button type="button" variant="outline" disabled={busy} onClick={() => void checkNow()}>
                {busy ? t('checking') : t('check-now')}
              </Button>
            ) : null}
            <Button type="submit">{tCommon('close')}</Button>
          </div>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        {checked ? (
          <p role="status" data-testid="check-result" className="text-sm font-medium">
            {checked === 'ok' ? t('check-ok') : t('check-failed')}
          </p>
        ) : null}
        {detail ? (
          <>
            {!detail.core && detail.state !== 'ACTIVE' && detail.state !== 'UNKNOWN' ? (
              <AutomationUnavailable>{t('unavailable-text', { name: name(detail) })}</AutomationUnavailable>
            ) : null}
            <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm" data-testid="interface-detail">
              <dt className="text-fg-muted">{t('col-status')}</dt>
              <dd>{badge(detail)}</dd>
              <dt className="text-fg-muted">{t('runs-as')}</dt>
              <dd>{detail.active ? runsAs(detail.runsAs) : '–'}</dd>
              <dt className="text-fg-muted">{t('last-check')}</dt>
              <dd>{when(detail.lastCheckAt)}</dd>
              <dt className="text-fg-muted">{t('last-success')}</dt>
              <dd>{when(detail.lastSuccessAt)}</dd>
              <dt className="text-fg-muted">{t('last-error')}</dt>
              <dd className="break-words">
                {detail.lastErrorAt ? formatDateTime(new Date(detail.lastErrorAt)) : '–'}
                {detail.lastErrorAt && detail.lastError ? <span className="block text-xs text-fg-muted">{detail.lastError}</span> : null}
              </dd>
              {detail.failuresInARow > 0 ? (
                <>
                  <dt className="text-fg-muted">{t('failures-in-a-row')}</dt>
                  <dd>{new Intl.NumberFormat(locale).format(detail.failuresInARow)}</dd>
                </>
              ) : null}
              {detail.waitingFiles ? (
                <>
                  <dt className="text-fg-muted">{t('waiting-files')}</dt>
                  <dd data-testid="waiting-files">
                    {t('waiting-files-text', {
                      count: detail.waitingFiles.count,
                      since: formatDateTime(new Date(detail.waitingFiles.since)),
                    })}
                  </dd>
                </>
              ) : null}
              <dt className="text-fg-muted">{t('personal-data')}</dt>
              <dd>{detail.sendsPersonalData ? t('personal-yes') : t('personal-no')}</dd>
              {detail.processor ? (
                <>
                  <dt className="text-fg-muted">{t('processor')}</dt>
                  <dd>
                    <Link href={`/settings/processors?open=${detail.processor.id}`} className="text-fg-brand hover:underline">
                      {detail.processor.name}
                    </Link>{' '}
                    · {processorState(detail.processor.state)}
                  </dd>
                </>
              ) : null}
            </dl>
            {detail.core ? (
              <p className="text-sm text-fg-muted">{t('core-note')}</p>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span>{t('switch-active')}</span>
                  <Switch
                    checked={detail.active}
                    label={t('switch-active')}
                    disabled={busy || !detail.may.change}
                    onChange={(next) => void change({ active: next })}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span>{t('switch-manual')}</span>
                  <Switch
                    checked={detail.mode === 'MANUAL'}
                    label={t('switch-manual')}
                    disabled={busy || !detail.may.change || !detail.active}
                    onChange={(next) => void change({ mode: next ? 'MANUAL' : 'AUTOMATIC' })}
                  />
                </div>
                <p className="text-xs text-fg-muted">{t('switch-note')}</p>
              </div>
            )}
            {status ? (
              <Link href="/settings/system" className={cn(buttonVariants({ variant: 'ghost', size: 'small' }), 'self-start')}>
                {t('errors-link')}
              </Link>
            ) : null}
          </>
        ) : null}
      </Sheet>
    </div>
  );
}
