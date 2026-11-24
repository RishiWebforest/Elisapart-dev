'use client';
// SA-17 Rollout & go-live. States: base, parallel run, approve production (confirm), approved.
// The shadow month (two more states) comes with MAX in step 8 (decision 4 of foundation.md).
import type { ModuleRowView, RolloutView } from '@elisapart/core';
import { CircleCheck, FlaskConical, Undo2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations, type Messages } from 'next-intl';
import { useState } from 'react';
import { ApproveGoLiveDialog } from '@/components/admin/approve-go-live';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { StageBadge } from '@/components/admin/stage-badge';
import { stageKey, useModuleNames } from '@/components/admin/stages';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatDate, formatDay } from '@/lib/format';

type ModuleKey = keyof Messages['modules'];

export function Rollout({ initial }: { initial: RolloutView }) {
  const t = useTranslations('units');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tModules = useTranslations('modules');
  const names = useModuleNames();
  const router = useRouter();
  const [approving, setApproving] = useState(false);
  const [approved, setApproved] = useState<string | null>(null);
  const view = initial;
  const approvable = view.units.filter((u) => u.mayApprove);
  const unitName = (unitId: string) => view.units.find((u) => u.id === unitId)?.shortName ?? '';
  const rowKeys = view.units[0]?.rows.map((r) => r.key) ?? [];

  function cell(row: ModuleRowView | undefined) {
    if (!row || row.stage === 'OFF') return <span className="text-fg-muted">—</span>;
    const label = t(stageKey(row.stage));
    return (
      <span className="flex flex-col items-start gap-1">
        <StageBadge stage={row.stage} label={label} />
        {row.pendingGoLive ? (
          <span className="text-xs text-fg-muted">{t('from-date', { date: formatDay(row.pendingGoLive.effectiveDate) })}</span>
        ) : null}
        {row.parallelRun ? (
          <span className="text-xs text-fg-muted">{t('parallel-until', { date: formatDay(row.parallelRun.plannedEndOn) })}</span>
        ) : null}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('rollout-golive')}
        subtitle={t('rollout-subtitle')}
        actions={
          approvable.length > 0 ? (
            <Button
              onClick={() => {
                setApproved(null);
                setApproving(true);
              }}
            >
              {tSystem('approve-for-production')}
            </Button>
          ) : null
        }
      />
      <SectionTabs
        label={tNav('hotels-central')}
        tabs={[
          { href: '/settings/hotels', label: tNav('hotels-central') },
          { href: '/settings/rollout', label: tNav('rollout-golive') },
        ]}
        current="/settings/rollout"
      />
      <p className="text-sm text-fg-muted">{tSystem('a-module-goes-live-only')}</p>
      {approved ? (
        <Alert tone="success" title={tSystem('production-approved')}>
          {approved}
        </Alert>
      ) : null}

      <Panel title={tSystem('modules-per-hotel')}>
        {/* U-3 exception: this matrix scrolls sideways with many hotels, so its headings are not pinned. */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-sm">
            <thead className="bg-muted text-xs text-fg-muted">
              <tr>
                <th className="px-3 py-2 text-start font-medium">{t('col-module')}</th>
                {view.units.map((u) => (
                  <th key={u.id} className="px-3 py-2 text-start font-medium">
                    {u.shortName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowKeys.map((key) => (
                <tr key={key} className="border-t border-border">
                  <th scope="row" className="px-3 py-2 text-start font-medium">
                    {tModules(key as ModuleKey)}
                  </th>
                  {view.units.map((u) => (
                    <td key={u.id} className="px-3 py-2">
                      {cell(u.rows.find((r) => r.key === key))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="flex flex-col gap-2 md:hidden">
          {rowKeys.map((key) => (
            <li key={key} className="rounded-md border border-border px-4 py-3">
              <p className="text-sm font-medium">{tModules(key as ModuleKey)}</p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {view.units.map((u) => (
                  <div key={u.id} className="contents">
                    <dt className="text-fg-muted">{u.shortName}</dt>
                    <dd>{cell(u.rows.find((r) => r.key === key))}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={tSystem('golive-log')}>
        {view.goLiveLog.length === 0 ? <p className="text-sm text-fg-muted">{t('log-empty')}</p> : null}
        <ul className="flex flex-col gap-2">
          {view.goLiveLog.map((entry) => {
            const modules = names(entry.rows.map((k) => ({ key: k })));
            const parallel = entry.parallelRunUntil ? ` · ${t('parallel-until', { date: formatDay(entry.parallelRunUntil) })}` : '';
            return (
              <li
                key={`${entry.kind}-${entry.unitId}-${entry.at}`}
                className="flex items-start gap-3 rounded-md border border-border px-4 py-3"
              >
                {entry.kind === 'GO_LIVE' ? (
                  <CircleCheck aria-hidden className="mt-0.5 size-5 text-status-success-fg" />
                ) : entry.kind === 'PILOT' ? (
                  <FlaskConical aria-hidden className="mt-0.5 size-5 text-status-active-fg" />
                ) : (
                  <Undo2 aria-hidden className="mt-0.5 size-5 text-fg-muted" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {entry.kind === 'GO_LIVE'
                      ? t('log-golive-title', { modules, unit: unitName(entry.unitId) })
                      : entry.kind === 'PILOT'
                        ? t('log-pilot-title', { unit: unitName(entry.unitId) })
                        : t(entry.kind === 'CANCELLED' ? 'log-cancelled-title' : 'log-withdrawn-title', {
                            modules,
                            unit: unitName(entry.unitId),
                          })}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {entry.kind === 'GO_LIVE'
                      ? t('log-golive-meta', {
                          date: formatDay(entry.effectiveDate),
                          by: entry.by,
                          at: formatDate(new Date(entry.at)),
                          version: entry.releaseVersion ?? '',
                        }) + parallel
                      : entry.kind === 'PILOT'
                        ? t('log-pilot-meta', { modules, date: formatDay(entry.effectiveDate), by: entry.by })
                        : entry.kind === 'CANCELLED'
                          ? t('log-cancelled-meta', { date: formatDay(entry.effectiveDate), by: entry.by })
                          : t('log-withdrawn-meta', { date: formatDay(entry.effectiveDate), by: entry.by })}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </Panel>

      {approving ? (
        <ApproveGoLiveDialog
          open
          onClose={() => setApproving(false)}
          units={approvable.map((u) => ({ id: u.id, name: u.shortName, rows: u.rows }))}
          releaseVersion={view.releaseVersion}
          onApproved={(unit, rows) => {
            const entry = unit.goLiveLog.find((e) => e.kind === 'GO_LIVE');
            setApproved(
              entry
                ? t('approved-text', {
                    hotel: unit.name,
                    modules: names(rows.map((key) => ({ key }))),
                    date: formatDay(entry.effectiveDate),
                    by: entry.by,
                    at: formatDate(new Date(entry.at)),
                    version: entry.releaseVersion ?? '',
                  })
                : null,
            );
            setApproving(false);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
