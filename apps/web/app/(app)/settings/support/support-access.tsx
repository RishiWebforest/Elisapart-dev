'use client';
// SA-25 Support access. States: base, grant, active, expired, confirm end. Access is for one hotel
// and a fixed time; HR and payroll data are left out unless each sensitive right is ticked and then
// confirmed a second time.
import type { SupportAccessView, SupportGrantView } from '@elisapart/core';
import { History, LockKeyhole } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { usePermissionName, useRowName } from '@/components/admin/access';
import { checkClass, Choices, selectClass, SheetFooter, textareaClass, useSave } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { UsersTabs } from '@/components/admin/users-tabs';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateTimeField } from '@/components/ui/date-field';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { userErrors, type Say } from '@/lib/admin-errors';
import { More, useMore } from '@/components/admin/more';
import { api, apiPage } from '@/lib/api';
import { clockTimeExists, formatDate, formatDateTime, formatTime, fromFieldValue, toFieldValue } from '@/lib/format';
import { momentValue } from '@/lib/day-input';
import { newId } from '@/lib/ids';

const SENSITIVE_AREA = 'hr-payroll-data';
const DAY = 86_400_000;

/** "10.03.2026, 09:15–18:00", or both dates when the access runs over midnight. */
function period(grant: { startsAt: string; endsAt: string; endedAt: string | null }): string {
  const from = new Date(grant.startsAt);
  const until = new Date(grant.endedAt ?? grant.endsAt);
  return formatDate(from) === formatDate(until)
    ? `${formatDate(from)}, ${formatTime(from)}–${formatTime(until)}`
    : `${formatDateTime(from)} – ${formatDateTime(until)}`;
}

export function SupportAccess({ view }: { view: SupportAccessView }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const rowName = useRowName();
  const say: Say = (key, values) => t(key as never, values as never);
  const [granting, setGranting] = useState(false);
  const [ending, setEnding] = useState<SupportGrantView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The server's time of this page load, so that the first render is the same on both sides.
  const [loadedAt] = useState(() => Date.now());

  const current = view.grants.filter((g) => g.state === 'ACTIVE' || g.state === 'PLANNED');
  // U-10: the history shows its newest part; "more" adds the access given before.
  const past = useMore(
    view.grants.filter((g) => g.state === 'EXPIRED' || g.state === 'ENDED'),
    view.nextCursor,
    (cursor) => apiPage<SupportGrantView[]>(`/admin/support-grants/history?cursor=${encodeURIComponent(cursor)}`),
  );
  const history = past.rows;
  const active = current.filter((g) => g.state === 'ACTIVE');
  // Review 05 fixes (the open point of 25 Nov): the notice is about the newest access only; one that expired
  // before a newer access started and ended says nothing any more.
  const newest = history[0];
  const lastExpired = newest && newest.state === 'EXPIRED' && loadedAt - new Date(newest.endsAt).getTime() < DAY ? newest : undefined;
  const areaNames = (grant: SupportGrantView) =>
    grant.areas.map((key) => (key === SENSITIVE_AREA ? t('support-area-sensitive') : rowName(key))).join(', ') || '—';
  const ordinaryAreas = (grant: SupportGrantView) =>
    grant.areas
      .filter((key) => key !== SENSITIVE_AREA)
      .map(rowName)
      .join(', ') || '—';
  const stateText = (grant: SupportGrantView) => t(`support-state-${grant.state.toLowerCase()}` as 'support-state-active');

  async function end() {
    if (!ending) return;
    setBusy(true);
    setProblem(null);
    try {
      await api(`/admin/support-grants/${ending.id}/end`, { body: {} });
      setEnding(null);
      router.refresh();
    } catch (error) {
      setProblem(userErrors(error, say).form ?? t('error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={tNav('support-access')} subtitle={t('support-subtitle')} />
      <UsersTabs current="/settings/support" support />

      {active.map((grant) => (
        <Alert key={grant.id} tone="warning" title={tSystem('support-access-active')}>
          {t('support-active-banner', {
            name: grant.supportUser.displayName,
            unit: grant.unit?.shortName ?? '—',
            until: formatDateTime(new Date(grant.endsAt)),
            areas: ordinaryAreas(grant),
            sensitive: grant.sensitiveKeys.length > 0 ? 'yes' : 'no',
          })}
        </Alert>
      ))}
      {active.length === 0 && lastExpired ? (
        <Alert tone="neutral" title={tSystem('support-access-expired')}>
          {t('support-expired-banner', { date: formatDateTime(new Date(lastExpired.endsAt)) })}
        </Alert>
      ) : null}

      <Panel title={tSystem('active-access')}>
        {current.length === 0 ? <p className="text-sm text-fg-muted">{tSystem('no-active-support-access')}</p> : null}
        <ul className="flex flex-col gap-2">
          {current.map((grant) => (
            <li key={grant.id} className="flex items-center gap-3 rounded-md border border-border px-4 py-3">
              <LockKeyhole aria-hidden className="size-5 text-fg-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{grant.supportUser.displayName}</p>
                <p className="text-xs text-fg-muted">
                  {[
                    grant.unit?.shortName ?? '—',
                    period(grant),
                    t('support-reading', { areas: areaNames(grant) }),
                    t('support-reason', { reason: grant.reason }),
                    ...(grant.state === 'PLANNED' ? [stateText(grant)] : []),
                  ].join(' · ')}
                </p>
              </div>
              <Button variant="ghost" size="small" onClick={() => setEnding(grant)}>
                {t('end')}
              </Button>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={tCommon('history')}>
        {history.length === 0 ? <p className="text-sm text-fg-muted">{t('support-no-history')}</p> : null}
        <ul className="flex flex-col gap-2">
          {history.map((grant) => (
            <li key={grant.id} className="flex items-center gap-3 rounded-md border border-border px-4 py-3">
              <History aria-hidden className="size-5 text-fg-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {grant.supportUser.displayName} · {grant.unit?.shortName ?? '—'}
                </p>
                <p className="text-xs text-fg-muted">
                  {[period(grant), t('support-reading', { areas: areaNames(grant) }), stateText(grant)].join(' · ')}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <More more={past.more} />
      </Panel>

      <div>
        <Button onClick={() => setGranting(true)}>{tSystem('grant-support-access')}</Button>
      </div>
      <p className="text-xs text-fg-muted">{tSystem('hr-and-payroll-data-are')}</p>

      {granting ? (
        <GrantSheet
          view={view}
          onClose={() => setGranting(false)}
          onDone={() => {
            setGranting(false);
            router.refresh();
          }}
        />
      ) : null}

      <Dialog
        open={ending !== null}
        onClose={() => {
          setEnding(null);
          setProblem(null);
        }}
        title={tSystem('end-support-access-now')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setEnding(null)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void end()}>
              {t('end')}
            </Button>
          </>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <p className="text-sm text-fg-muted">{ending ? t('support-end-text', { time: formatDateTime(new Date(ending.endsAt)) }) : ''}</p>
      </Dialog>
    </div>
  );
}

function GrantSheet({ view, onClose, onDone }: { view: SupportAccessView; onClose: () => void; onDone: () => void }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const rowName = useRowName();
  const permissionName = usePermissionName();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  // One id for the whole dialog: a repeat after the identity check creates the same grant, not a second one.
  const [id] = useState(() => newId());
  const [supportUserId, setSupportUserId] = useState(view.accounts.length === 1 ? (view.accounts[0]?.id ?? '') : '');
  const [unitId, setUnitId] = useState(view.units.length === 1 ? (view.units[0]?.id ?? '') : '');
  const [areas, setAreas] = useState<string[]>([]);
  const [sensitive, setSensitive] = useState<string[]>([]);
  // U-11: a day and a clock time each, in hotel time. Whole only when both are real.
  const [from, setFrom] = useState(() => {
    const [day = '', time = ''] = toFieldValue(new Date()).split('T');
    return { day, time };
  });
  const [until, setUntil] = useState({ day: '', time: '' });
  const startsAt = momentValue(from.day, from.time);
  const endsAt = momentValue(until.day, until.time);
  /** DT-1: a clock time the hotel's clocks skip on the night they go forward does not exist. */
  const exists = (value: string) => clockTimeExists(value);
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const sensitiveArea = view.areas.find((area) => area.key === SENSITIVE_AREA);
  const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  const unit = view.units.find((u) => u.id === unitId);

  function send(confirmations: string[]) {
    setConfirming(false);
    void save(() =>
      api(`/admin/support-grants/${id}`, {
        method: 'PUT',
        body: {
          supportUserId,
          unitId,
          areas,
          includedSensitiveKeys: sensitive,
          confirmations,
          startsAt: fromFieldValue(startsAt ?? '').toISOString(),
          endsAt: fromFieldValue(endsAt ?? '').toISOString(),
          reason: reason.trim(),
        },
      }),
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!supportUserId) fields.supportUserId = t('required');
    if (!unitId) fields.unitId = t('required');
    if (areas.length === 0) fields.areas = t('support-choose-area');
    else if (areas.includes(SENSITIVE_AREA) && sensitive.length === 0) fields.areas = t('support-choose-sensitive');
    const check = (part: { day: string; time: string }, whole: string | null) =>
      !part.day || !part.time ? t('required') : !whole ? tCommon('not-a-date') : !exists(whole) ? tCommon('no-such-time') : undefined;
    const fromProblem = check(from, startsAt);
    const untilProblem = check(until, endsAt);
    if (fromProblem) fields.startsAt = fromProblem;
    if (untilProblem) fields.endsAt = untilProblem;
    else if (startsAt && endsAt && endsAt <= startsAt) fields.endsAt = t('end-before-start');
    if (!reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    // P-2: sensitive rights are confirmed a second time, one by one, before anything is sent.
    if (sensitive.length > 0) setConfirming(true);
    else send([]);
  }

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={tSystem('grant-support-access')}
        subtitle={t('support-grant-subtitle')}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={onClose} busy={busy || view.accounts.length === 0} label={tSystem('grant-access')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {view.accounts.length === 0 ? <Alert tone="warning" title={t('support-no-account')} /> : null}
        <Field label={`${tSystem('access-for')} *`} htmlFor="support-account" error={errors.fields.supportUserId}>
          <select id="support-account" className={selectClass} value={supportUserId} onChange={(e) => setSupportUserId(e.target.value)}>
            <option value="">{t('choose')}</option>
            {view.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.displayName}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`${t('field-hotel')} *`} htmlFor="support-unit" error={errors.fields.unitId}>
          <select id="support-unit" className={selectClass} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">{t('choose')}</option>
            {view.units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <Choices legend={`${tSystem('areas')} *`} error={errors.fields.areas}>
          {view.areas
            .filter((area) => area.key !== SENSITIVE_AREA)
            .map((area) => (
              <label key={area.key} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className={checkClass}
                  checked={areas.includes(area.key)}
                  onChange={() => setAreas(toggle(areas, area.key))}
                />
                {t('support-area-read', { area: rowName(area.key) })}
              </label>
            ))}
          {sensitiveArea ? (
            <>
              <label className="flex items-center gap-2 text-sm text-fg-muted">
                <input
                  type="checkbox"
                  className={checkClass}
                  checked={areas.includes(SENSITIVE_AREA)}
                  onChange={() => {
                    if (areas.includes(SENSITIVE_AREA)) setSensitive([]);
                    setAreas(toggle(areas, SENSITIVE_AREA));
                  }}
                />
                {t('support-area-sensitive')}
              </label>
              {areas.includes(SENSITIVE_AREA) ? (
                <div className="flex flex-col gap-2 ps-6">
                  <p className="text-xs text-fg-muted">{t('support-sensitive-hint')}</p>
                  {sensitiveArea.sensitiveKeys.map((key) => (
                    <label key={key} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className={checkClass}
                        checked={sensitive.includes(key)}
                        onChange={() => setSensitive(toggle(sensitive, key))}
                      />
                      {permissionName(key)}
                    </label>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </Choices>
        <Field label={`${tSystem('from')} *`} htmlFor="support-from" error={errors.fields.startsAt} hint={t('hotel-time-hint')}>
          <DateTimeField
            id="support-from"
            day={from.day}
            time={from.time}
            invalid={Boolean(errors.fields.startsAt)}
            onChange={(day, time) => setFrom({ day, time })}
          />
        </Field>
        <Field
          label={`${t('field-until')} *`}
          htmlFor="support-until"
          error={errors.fields.endsAt}
          hint={t('support-max', { hours: view.maxHours })}
        >
          <DateTimeField
            id="support-until"
            day={until.day}
            time={until.time}
            min={startsAt?.slice(0, 10)}
            invalid={Boolean(errors.fields.endsAt)}
            onChange={(day, time) => setUntil({ day, time })}
          />
        </Field>
        <Field label={`${t('field-reason')} *`} htmlFor="support-reason" error={errors.fields.reason}>
          <textarea
            id="support-reason"
            rows={3}
            className={textareaClass}
            value={reason}
            aria-invalid={Boolean(errors.fields.reason) || undefined}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </Sheet>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t('support-confirm-title')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => send(sensitive)}>
              {t('support-confirm-button')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-muted">
          {t('support-confirm-text', {
            unit: unit?.name ?? '—',
            until: endsAt && exists(endsAt) ? formatDateTime(fromFieldValue(endsAt)) : '—',
          })}
        </p>
        <ul className="list-disc ps-5 text-sm">
          {sensitive.map((key) => (
            <li key={key}>{permissionName(key)}</li>
          ))}
        </ul>
      </Dialog>
      {stepUpDialog}
    </>
  );
}
