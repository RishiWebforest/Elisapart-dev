'use client';
// SA-05 Rights editor. States: base, time-limited right, expired, field hidden with replacement
// text, cross-property, add right, change profile, confirm restore default profile, plus the detail
// of one row (each right with its source, dates and "revoke"). Read / Edit / Approve come from the
// person's profiles; every individual right has its own row.
import type { CataloguePermission, IndividualRight, RightsSummaryRow, ScopeRights, UserRightsView } from '@elisapart/core';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { ClickableRow, RowArrow } from '@/components/admin/clickable-row';
import { stickyHeadClass } from '@/components/admin/list-toolbar';
import { lastDay, useCellText, useFieldName, usePermissionName, useRoleName, useRowName, useScopeLabel } from '@/components/admin/access';
import { Badge } from '@/components/admin/badge';
import { PageHeader } from '@/components/admin/page-header';
import { HistoryButton } from '@/components/history/history-panel';
import { Pagination } from '@/components/admin/pagination';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { userErrors, type Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { AccountPanel } from './account-panel';
import { AddRightSheet, AssignHotelsSheet, ChangeProfileSheet, FieldRightSheet, RestoreDialog } from './rights-sheets';

type Line =
  { id: string; kind: 'profile'; scope: ScopeRights; row: RightsSummaryRow } | { id: string; kind: 'individual'; right: IndividualRight };

// The rights of one person: ten lines a page to start with, so the panels below stay in sight.
const FIRST_PAGE_SIZE = 10;
const LEVELS = ['READ', 'EDIT', 'APPROVE'] as const;

export function RightsEditor({
  view,
  catalogue,
  dataExport = false,
}: {
  view: UserRightsView;
  catalogue: CataloguePermission[];
  /** Slice 2g: "Data export" (SA-24) for who makes a person's data export. */
  dataExport?: boolean;
}) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tUnits = useTranslations('units');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const roleName = useRoleName();
  const scopeLabel = useScopeLabel();
  const rowName = useRowName();
  const permissionName = usePermissionName();
  const fieldName = useFieldName();
  const cellText = useCellText();
  const say: Say = (key, values) => t(key as never, values as never);
  const [sheet, setSheet] = useState<null | 'add' | 'profile' | 'field' | 'hotels' | 'restore'>(null);
  const [detail, setDetail] = useState<Line | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(FIRST_PAGE_SIZE);
  const [revokeReason, setRevokeReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { account } = view;
  const running = view.individual.filter((r) => r.state === 'ACTIVE' || r.state === 'FUTURE');
  const ended = view.individual.filter((r) => r.state === 'EXPIRED' || r.state === 'REVOKED');
  const limited = running.filter((r) => r.state === 'ACTIVE' && r.effect === 'GRANT' && r.validTo);
  const lines: Line[] = [
    ...running.map((right) => ({ id: right.id, kind: 'individual' as const, right })),
    ...view.scopes.flatMap((scope) =>
      scope.rows.map((row) => ({ id: `${scope.scopeType}:${scope.unit?.id ?? ''}:${row.rowKey}`, kind: 'profile' as const, scope, row })),
    ),
    ...ended.map((right) => ({ id: right.id, kind: 'individual' as const, right })),
  ];
  const pages = Math.max(1, Math.ceil(lines.length / pageSize));
  const current = Math.min(page, pages);
  const shown = lines.slice((current - 1) * pageSize, current * pageSize);

  const rightName = (right: IndividualRight) =>
    right.permissionKey ? permissionName(right.permissionKey) : t('all-of-module', { module: rowName(right.rowKey) });
  const validText = (line: Line): string => {
    if (line.kind === 'profile') return line.scope.endsAt ? t('until', { date: lastDay(line.scope.endsAt) }) : t('unlimited');
    const { right } = line;
    if (right.state === 'EXPIRED') return t('expired-on', { date: right.endedAt ? lastDay(right.endedAt) : '' });
    if (right.state === 'REVOKED') return t('revoked-on', { date: right.endedAt ? formatDate(new Date(right.endedAt)) : '' });
    if (right.state === 'FUTURE') return t('from', { date: formatDate(new Date(right.validFrom)) });
    return right.validTo ? t('until', { date: lastDay(right.validTo) }) : t('unlimited');
  };
  const levelText = (line: Line, level: (typeof LEVELS)[number]): string => {
    if (line.kind === 'profile') return cellText(line.row[level === 'READ' ? 'read' : level === 'EDIT' ? 'edit' : 'approve']);
    const { right } = line;
    if (right.state === 'EXPIRED' || right.state === 'REVOKED') return '—';
    if (right.level !== null && right.level !== level) return '—';
    return right.effect === 'DENY' ? t('cell-denied') : t('cell-all');
  };
  const nameOf = (line: Line) => (line.kind === 'profile' ? rowName(line.row.rowKey) : rightName(line.right));
  // A right for "the department" names the departments the person heads there (review 05 fixes, part 5).
  const departmentsOf = (line: Line): string[] => {
    const scope = line.kind === 'profile' ? line.scope : line.right;
    const forDepartment =
      line.kind === 'profile'
        ? [line.row.read, line.row.edit, line.row.approve].includes('DEPARTMENT')
        : line.right.recordScope === 'DEPARTMENT';
    if (!forDepartment || scope.scopeType !== 'UNIT') return [];
    return view.headedDepartments.find((h) => h.unitId === scope.unit?.id)?.names ?? [];
  };
  const whereOf = (line: Line) => [scopeLabel(line.kind === 'profile' ? line.scope : line.right), ...departmentsOf(line)].join(' · ');

  function done() {
    setSheet(null);
    setDetail(null);
    setRevokeReason('');
    router.refresh();
  }

  async function revoke(event: FormEvent, right: IndividualRight) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api(`/admin/users/${account.id}/overrides/${right.id}/revoke`, {
        body: revokeReason.trim() ? { reason: revokeReason.trim() } : {},
      });
      done();
    } catch (error) {
      setProblem(userErrors(error, say).form ?? t('error'));
    } finally {
      setBusy(false);
    }
  }

  const profiles = view.assignments.filter((a) => a.state === 'ACTIVE');
  const subtitle = [account.displayName, ...new Set(profiles.map((a) => `${roleName(a.role, false)} ${scopeLabel(a)}`))].join(' · ');
  const fieldState = (field: UserRightsView['fields'][number]) => {
    const seen = field.units.filter((u) => u.visible);
    if (seen.length === 0) {
      if (field.lastFourShown) return t('field-last-four');
      return field.replacementText ? t('field-hidden-text', { text: field.replacementText }) : t('field-hidden');
    }
    return seen
      .map((u) => {
        const unit = view.grantUnits.find((g) => g.id === u.unitId)?.shortName ?? '';
        if (u.via === 'PROFILE') return t('field-visible-profile', { hotel: unit });
        return u.validTo ? t('field-visible-until', { hotel: unit, date: lastDay(u.validTo) }) : t('field-visible', { hotel: unit });
      })
      .join(' · ');
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tSystem('rights')}
        subtitle={subtitle}
        crumbsLabel={tUnits('breadcrumb')}
        crumbs={[{ label: tNav('users'), href: '/settings/users' }, { label: account.displayName }, { label: tSystem('rights') }]}
        actions={<HistoryButton type="User" id={account.id} />}
      />

      {limited.map((right) => (
        <Alert key={right.id} tone="neutral" title={tSystem('timelimited-right')}>
          {t('limited-text', {
            right: rightName(right),
            hotel: scopeLabel(right),
            date: right.validTo ? lastDay(right.validTo) : '',
            by: right.grantedBy,
            reason: right.reason ?? '—',
          })}
        </Alert>
      ))}
      {ended
        .filter((right) => right.state === 'EXPIRED')
        .slice(0, 3)
        .map((right) => (
          <Alert key={right.id} tone="neutral" title={tSystem('timelimited-right-expired')}>
            {t('expired-text', { right: rightName(right), hotel: scopeLabel(right), date: right.endedAt ? lastDay(right.endedAt) : '' })}
          </Alert>
        ))}

      <AccountPanel account={account} mayManage={view.may.manageAccount} />

      <Panel title={tSystem('profile')}>
        <dl>
          <FieldRow label={tSystem('standard-profile')}>
            {view.assignments.length === 0 ? (
              t('no-profile')
            ) : (
              <ul className="flex flex-col gap-1">
                {view.assignments.map((a) => (
                  <li key={a.id}>
                    {roleName(a.role)} · {scopeLabel(a)}
                    {a.state === 'FUTURE' ? ` · ${t('from', { date: formatDate(new Date(a.validFrom)) })}` : ''}
                    {a.endsAt ? ` · ${t('until', { date: lastDay(a.endsAt) })}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </FieldRow>
          <FieldRow label={t('additional-rights')}>
            {running.length === 0 ? t('no-additional') : t('additional-count', { count: running.length, limited: limited.length })}
          </FieldRow>
        </dl>
      </Panel>

      <Panel title={tSystem('rights-per-module-and-hotel')}>
        {lines.length === 0 ? <p className="text-sm text-fg-muted">{t('no-rights')}</p> : null}
        <table className="hidden w-full text-sm md:table">
          <thead className={stickyHeadClass}>
            <tr>
              <th className="px-3 py-2 text-start font-medium">{tSystem('module')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('field-hotel')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('level-read')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('level-edit')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('level-approve')}</th>
              <th className="px-3 py-2 text-start font-medium">{t('col-valid')}</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {shown.map((line) => (
              <ClickableRow key={line.id} onOpen={() => setDetail(line)}>
                <td className="px-3 py-3">
                  <button type="button" onClick={() => setDetail(line)} className="text-start font-medium text-fg-brand hover:underline">
                    {nameOf(line)}
                  </button>
                  {line.kind === 'individual' ? <p className="text-xs text-fg-muted">{tSystem('additional-right')}</p> : null}
                </td>
                <td className="px-3 py-3 text-fg-muted">{whereOf(line)}</td>
                {LEVELS.map((level) => (
                  <td key={level} className="px-3 py-3">
                    {levelText(line, level)}
                  </td>
                ))}
                <td className="px-3 py-3 text-fg-muted">{validText(line)}</td>
                <RowArrow />
              </ClickableRow>
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 md:hidden">
          {shown.map((line) => (
            <li key={line.id}>
              <button
                type="button"
                onClick={() => setDetail(line)}
                className="flex w-full items-center gap-3 rounded-md border border-border px-4 py-3 text-start"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{nameOf(line)}</p>
                  <p className="text-xs text-fg-muted">
                    {whereOf(line)} · {validText(line)}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {t('level-read')}: {levelText(line, 'READ')} · {t('level-edit')}: {levelText(line, 'EDIT')} · {t('level-approve')}:{' '}
                    {levelText(line, 'APPROVE')}
                  </p>
                </div>
                <ChevronRight aria-hidden className="size-4 text-fg-muted rtl:rotate-180" />
              </button>
            </li>
          ))}
        </ul>
        {lines.length > FIRST_PAGE_SIZE ? (
          <Pagination
            page={current}
            limit={pageSize}
            total={lines.length}
            onChange={(nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
            }}
          />
        ) : null}
      </Panel>

      <Panel title={tSystem('field-rights')}>
        <dl>
          {view.fields.map((field) => (
            <FieldRow key={field.key} label={fieldName(field.key)}>
              {fieldState(field)}
            </FieldRow>
          ))}
        </dl>
      </Panel>

      <div className="flex flex-wrap gap-2">
        {view.may.grant ? (
          <>
            <Button onClick={() => setSheet('add')}>{tSystem('add-right')}</Button>
            <Button variant="outline" onClick={() => setSheet('profile')}>
              {tSystem('change-profile')}
            </Button>
            <Button variant="outline" onClick={() => setSheet('field')}>
              {tSystem('edit-field-right')}
            </Button>
            <Button variant="outline" onClick={() => setSheet('hotels')}>
              {tSystem('assign-hotels')}
            </Button>
            <Button variant="ghost" disabled={running.length === 0} onClick={() => setSheet('restore')}>
              {tSystem('restore-standard-profile')}
            </Button>
          </>
        ) : null}
        {view.may.sessions ? (
          <Link href={`/settings/users/${account.id}/sessions`} className={buttonVariants({ variant: 'outline' })}>
            {tSystem('sessions-devices')}
          </Link>
        ) : null}
        {dataExport ? (
          <Link href={`/settings/users/${account.id}/export`} className={buttonVariants({ variant: 'outline' })}>
            {tSystem('data-export')}
          </Link>
        ) : null}
      </div>
      <p className="text-xs text-fg-muted">{tSystem('additional-rights-can-have-a')}</p>

      <Dialog
        open={detail !== null}
        onClose={() => {
          setDetail(null);
          setProblem(null);
        }}
        title={detail ? `${nameOf(detail)} · ${whereOf(detail)}` : ''}
        closeLabel={t('close')}
        className="w-[min(100%-2rem,36rem)]"
      >
        {detail?.kind === 'profile' ? (
          <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto">
            {LEVELS.map((level) => {
              const rights = detail.row.rights.filter((r) => r.level === level);
              if (rights.length === 0) return null;
              return (
                <section key={level} className="flex flex-col gap-2">
                  <h3 className="text-sm font-semibold">{t(`level-${level.toLowerCase()}` as 'level-read')}</h3>
                  <ul className="flex flex-col gap-2">
                    {rights.map((right) => {
                      const narrow = right.recordScopes.find((scope) => scope !== 'ALL');
                      return (
                        <li key={right.key} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className={right.takenAway ? 'text-fg-muted line-through' : undefined}>{permissionName(right.key)}</span>
                          {right.takenAway ? <Badge tone="neutral">{t('taken-away')}</Badge> : null}
                          {!right.recordScopes.includes('ALL') && narrow ? (
                            <span className="text-fg-muted">· {cellText(narrow)}</span>
                          ) : null}
                          {right.sensitive ? <Badge tone="warning">{t('sensitive')}</Badge> : null}
                          <span className="text-xs text-fg-muted">{t('from-profile', { profile: right.roles.join(', ') })}</span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        ) : null}
        {detail?.kind === 'individual' ? (
          <>
            <dl>
              <FieldRow label={t('field-effect')}>{t(detail.right.effect === 'GRANT' ? 'effect-grant' : 'effect-deny')}</FieldRow>
              <FieldRow label={tCommon('status')}>
                <Badge tone={detail.right.state === 'ACTIVE' ? 'success' : detail.right.state === 'FUTURE' ? 'info' : 'neutral'}>
                  {t(`state-${detail.right.state.toLowerCase()}` as 'state-active')}
                </Badge>
                {detail.right.sensitive ? (
                  <span className="ms-2">
                    <Badge tone="warning">{t('sensitive')}</Badge>
                  </span>
                ) : null}
              </FieldRow>
              <FieldRow label={t('col-valid')}>
                {t('from', { date: formatDate(new Date(detail.right.validFrom)) })} · {validText(detail)}
              </FieldRow>
              <FieldRow label={t('field-reason')}>{detail.right.reason ?? '—'}</FieldRow>
              <FieldRow label={t('granted-by')}>{detail.right.grantedBy}</FieldRow>
            </dl>
            {problem ? <Alert tone="danger" title={problem} /> : null}
            {view.may.grant && detail.right.source === 'MANUAL' && (detail.right.state === 'ACTIVE' || detail.right.state === 'FUTURE') ? (
              <form onSubmit={(event) => void revoke(event, detail.right)} className="flex flex-col gap-3 border-t border-border pt-4">
                <Field label={t('field-reason')} htmlFor="revoke-reason">
                  <Input id="revoke-reason" value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} />
                </Field>
                <Button type="submit" variant="destructive" disabled={busy}>
                  {t('revoke')}
                </Button>
              </form>
            ) : null}
          </>
        ) : null}
      </Dialog>

      {sheet === 'add' ? <AddRightSheet view={view} catalogue={catalogue} open onClose={() => setSheet(null)} onDone={done} /> : null}
      {sheet === 'profile' ? <ChangeProfileSheet view={view} open onClose={() => setSheet(null)} onDone={done} /> : null}
      {sheet === 'field' ? <FieldRightSheet view={view} open onClose={() => setSheet(null)} onDone={done} /> : null}
      {sheet === 'hotels' ? <AssignHotelsSheet view={view} open onClose={() => setSheet(null)} onDone={done} /> : null}
      {sheet === 'restore' ? <RestoreDialog view={view} open onClose={() => setSheet(null)} onDone={done} /> : null}
    </div>
  );
}
