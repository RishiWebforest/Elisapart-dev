'use client';
// SA-14 View as user. States: base (start form and log), active (what the person sees, end view),
// ended (a note with the logged entry). The banner across every page is part of the shell.
import type { ActiveView, RightsSummaryRow, ViewAsPage, ViewLogEntry } from '@elisapart/core';
import { Eye, History } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { useCellText, useRoleName, useRowName } from '@/components/admin/access';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { useStepUp } from '@/components/admin/step-up';
import { useEndView } from '@/components/admin/use-end-view';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { listLoader, PickerField } from '@/components/ui/picker';
import { userErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { More, useMore } from '@/components/admin/more';
import { api, apiPage } from '@/lib/api';
import { formatDate, formatTime } from '@/lib/format';

function Heading() {
  const t = useTranslations('users');
  const tNav = useTranslations('nav');
  const tAudit = useTranslations('audit');
  return (
    <>
      <PageHeader title={tNav('view-as-user')} subtitle={t('view-subtitle')} />
      {/* "Audit" (SA-13, slice 2d) beside it: whoever may view as a person is a Super Admin with the
          central audit right. System status joins with slice 2h. */}
      <SectionTabs
        label={tNav('audit-support')}
        tabs={[
          { href: '/settings/audit', label: tAudit('tab-audit') },
          { href: '/settings/view-as', label: tNav('view-as-user') },
        ]}
        current="/settings/view-as"
      />
    </>
  );
}

export function ViewAsActive({
  view,
  seen,
  units,
}: {
  view: ActiveView;
  seen: { unitId: string; rows: RightsSummaryRow[] }[];
  units: { id: string; shortName: string }[];
}) {
  const t = useTranslations('users');
  const tAudit = useTranslations('audit');
  const rowName = useRowName();
  const cellText = useCellText();
  const { endView, busy } = useEndView();
  const name = view.target.displayName;
  const withRows = seen.filter((unit) => unit.rows.length > 0);

  return (
    <div className="flex flex-col gap-6">
      <Heading />
      <Alert tone="warning" title={t('view-active-title', { name })}>
        {t('view-active-text', { time: formatTime(new Date(view.startedAt)), end: formatTime(new Date(view.endsAt)) })}
      </Alert>
      <div>
        <Button variant="destructive" disabled={busy} onClick={() => void endView()}>
          {tAudit('end-view')}
        </Button>
      </div>
      <Panel title={t('view-sees', { name })}>
        <p className="text-xs text-fg-muted">{t('view-sees-hint', { name })}</p>
        {withRows.length === 0 ? <p className="text-sm text-fg-muted">{t('view-sees-none')}</p> : null}
        {withRows.map((unit) => (
          <div key={unit.unitId} className="flex flex-col gap-2">
            {withRows.length > 1 ? (
              <h3 className="text-sm font-medium">{units.find((u) => u.id === unit.unitId)?.shortName ?? '—'}</h3>
            ) : null}
            <ul className="flex flex-col gap-2">
              {unit.rows.map((row) => (
                <li key={row.rowKey} className="flex items-center gap-3 rounded-md border border-border px-4 py-3">
                  <Eye aria-hidden className="size-5 text-fg-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{rowName(row.rowKey)}</p>
                    <p className="text-xs text-fg-muted">
                      {t('view-sees-row', { read: cellText(row.read), edit: cellText(row.edit), approve: cellText(row.approve) })}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </Panel>
    </div>
  );
}

export function ViewAsStart({ page, ended }: { page: ViewAsPage; ended: ViewLogEntry | null }) {
  const t = useTranslations('users');
  const tAudit = useTranslations('audit');
  const router = useRouter();
  const roleName = useRoleName();
  const say: Say = (key, values) => t(key as never, values as never);
  const { guarded, dialog: stepUpDialog } = useStepUp();
  const [targetUserId, setTargetUserId] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FormErrors>({ fields: {} });
  const [busy, setBusy] = useState(false);

  const targetLabel = (target: ViewAsPage['targets'][number]) => {
    const role = target.roles[0];
    const where = role ? (role.unit ?? (role.scopeType === 'ALL_HOTELS' ? t('scope-all-hotels') : t('scope-group'))) : null;
    return [target.displayName, role ? roleName(role, false) : null, where].filter(Boolean).join(' · ');
  };
  const chosenTarget = page.targets.find((target) => target.id === targetUserId) ?? null;
  const tPick = useTranslations('pickers');
  // U-10: the log shows its newest entries; "more" adds the ones before.
  const log = useMore(page.log, page.nextCursor, (cursor) =>
    apiPage<ViewLogEntry[]>(`/admin/view-as?cursor=${encodeURIComponent(cursor)}`),
  );
  const timeRange = (entry: ViewLogEntry) => {
    const from = new Date(entry.startedAt);
    return `${formatDate(from)}, ${formatTime(from)}–${entry.endedAt ? formatTime(new Date(entry.endedAt)) : t('view-running')}`;
  };
  const endNote = (entry: ViewLogEntry) =>
    entry.endReason === 'TIMEOUT' ? t('view-end-timeout') : entry.endReason === 'SESSION_ENDED' ? t('view-end-session') : null;

  function start(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!targetUserId) fields.targetUserId = t('required');
    if (!reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors({ fields: {} });
    void guarded(
      async () => {
        await api('/admin/view-as', { body: { targetUserId, reason: reason.trim() } });
        // The page and the shell around it now show the view.
        router.replace('/settings/view-as');
        router.refresh();
      },
      (error) => {
        setErrors(userErrors(error, say));
        setBusy(false);
      },
      () => setBusy(false),
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Heading />
      {ended?.endedAt ? (
        <Alert tone="neutral" title={tAudit('view-ended')}>
          {t('view-ended-text', {
            name: ended.target.displayName,
            from: formatTime(new Date(ended.startedAt)),
            until: formatTime(new Date(ended.endedAt)),
            minutes: Math.max(1, Math.round((new Date(ended.endedAt).getTime() - new Date(ended.startedAt).getTime()) / 60_000)),
            reason: ended.reason ?? '—',
          })}
        </Alert>
      ) : null}

      <form onSubmit={start} noValidate className="flex flex-col gap-6">
        <Panel title={tAudit('new-view')}>
          {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
          {page.targets.length === 0 ? <p className="text-sm text-fg-muted">{t('view-no-targets')}</p> : null}
          <Field label={`${t('field-person')} *`} htmlFor="view-target" error={errors.fields.targetUserId}>
            <PickerField
              id="view-target"
              value={chosenTarget ? { id: chosenTarget.id, label: targetLabel(chosenTarget) } : null}
              invalid={Boolean(errors.fields.targetUserId)}
              title={tPick('choose-person')}
              searchLabel={tPick('search-name')}
              placeholder={t('choose-person')}
              load={listLoader(
                page.targets.map((target) => ({
                  id: target.id,
                  label: target.displayName,
                  sub: targetLabel(target).replace(`${target.displayName} · `, ''),
                })),
              )}
              onChange={(item) => setTargetUserId(item?.id ?? '')}
            />
          </Field>
          <Field label={`${t('field-reason')} *`} htmlFor="view-reason" error={errors.fields.reason}>
            <Input
              id="view-reason"
              maxLength={500}
              value={reason}
              invalid={Boolean(errors.fields.reason)}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <p className="text-xs text-fg-muted">
            {tAudit('you-see-exactly-what-the')} {t('view-max', { minutes: page.maxMinutes })}
          </p>
        </Panel>
        <div>
          <Button type="submit" disabled={busy}>
            {tAudit('start-view')}
          </Button>
        </div>
      </form>

      <Panel title={t('view-log')}>
        {page.log.length === 0 ? <p className="text-sm text-fg-muted">{t('view-log-empty')}</p> : null}
        <ul className="flex flex-col gap-2">
          {log.rows.map((entry) => (
            <li key={entry.id} className="flex items-center gap-3 rounded-md border border-border px-4 py-3">
              <History aria-hidden className="size-5 text-fg-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {entry.target.displayName} · {timeRange(entry)}
                </p>
                <p className="text-xs text-fg-muted">
                  {[entry.admin.displayName, entry.reason, endNote(entry)].filter(Boolean).join(' · ')}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <More more={log.more} />
      </Panel>
      {stepUpDialog}
    </div>
  );
}
