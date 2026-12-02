'use client';
// ADM-22 Onboarding and ADM-23 Offboarding (build step 3, part 3), tabs of the employee record. The
// onboarding checklist is worked out from the record (ON-1): each line says what is missing and who
// completes it; "Finish onboarding" only when every item is done or does not apply (ON-2). Offboarding
// shows the exit, the day of deactivation and what is still open (OF-1); the Super Admin can deactivate at
// once with a reason (OF-4).
import type { Offboarding, Onboarding, OnboardingItem } from '@elisapart/core';
import { CheckCircle2, Circle, MinusCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, SheetFooter } from '@/components/admin/form';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';

function useErrors() {
  const tEmployees = useTranslations('employees');
  const tUsers = useTranslations('users');
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  return (error: unknown) => hrErrors(error, say, shared);
}

export function OnboardingTab({ data }: { data: Onboarding }) {
  const t = useTranslations('lifecycle');
  const tUsers = useTranslations('users');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const mapError = useErrors();
  const [skipping, setSkipping] = useState<OnboardingItem | null>(null);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const label = (item: OnboardingItem) =>
    item.key.startsWith('document:')
      ? t('item-document', { name: (locale === 'en' && item.labelEn) || item.label || '' })
      : t(`item-${item.key}` as never);

  async function send(path: string, method: string, body: unknown) {
    setBusy(true);
    setProblem(null);
    try {
      await api(path, { method, body });
      setSkipping(null);
      router.refresh();
    } catch (error) {
      const mapped = mapError(error);
      if (skipping) setErrors(mapped);
      else setProblem(mapped.form ?? tUsers('error'));
    } finally {
      setBusy(false);
    }
  }

  function submitSkip(event: FormEvent) {
    event.preventDefault();
    if (!skipping) return;
    if (!reason.trim()) return setErrors({ fields: { reason: tUsers('required') } });
    void send(`/admin/employees/${data.employeeId}/onboarding/items/${skipping.key}`, 'PUT', {
      version: data.version,
      reason: reason.trim(),
    });
  }

  const finished = data.onboardedAt !== null;
  // F-22: kept in the person's home hotel; a reader who does not see it gets no checklist here.
  if (data.managedElsewhere) return <Alert tone="info" title={t('managed-elsewhere')} />;
  return (
    <div className="flex flex-col gap-4" data-onboarding>
      {problem ? <Alert tone="danger" title={problem} /> : null}
      <Panel
        title={t('onboarding')}
        actions={
          finished ? (
            <Badge tone="success">{t('finished', { date: formatDay(data.onboardedAt?.slice(0, 10) ?? '') })}</Badge>
          ) : (
            <Button
              disabled={!data.may.finish || busy}
              onClick={() => void send(`/admin/employees/${data.employeeId}/onboarding/finish`, 'POST', { version: data.version })}
            >
              {t('finish')}
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">{t('progress', { done: data.done, total: data.total })}</p>
          <div className="h-2 overflow-hidden rounded-full bg-status-neutral-bg" aria-hidden>
            <div className="h-full bg-fg-brand" style={{ width: `${data.total ? (data.done / data.total) * 100 : 0}%` }} />
          </div>
        </div>
        <ul className="flex flex-col gap-2">
          {data.items.map((item) => (
            <li
              key={item.key}
              className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3"
              data-onboarding-item={item.key}
            >
              {item.done ? (
                <CheckCircle2 className="size-5 text-status-success-fg" aria-hidden />
              ) : item.notApplicable ? (
                <MinusCircle className="size-5 text-fg-muted" aria-hidden />
              ) : (
                <Circle className="size-5 text-fg-muted" aria-hidden />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-medium">{label(item)}</p>
                <p className="text-xs text-fg-muted">
                  {item.done
                    ? t('done')
                    : item.notApplicable
                      ? t('not-applicable', { reason: item.notApplicable })
                      : item.by === 'central'
                        ? t('missing-central')
                        : t('missing-hotel')}
                </p>
              </div>
              {!finished && data.may.markNotApplicable && item.skippable && !item.done ? (
                item.notApplicable ? (
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void send(`/admin/employees/${data.employeeId}/onboarding/items/${item.key}`, 'PUT', {
                        version: data.version,
                        reason: null,
                      })
                    }
                  >
                    {t('applies-again')}
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="small"
                    onClick={() => {
                      setReason('');
                      setErrors(noErrors);
                      setSkipping(item);
                    }}
                  >
                    {t('mark-not-applicable')}
                  </Button>
                )
              ) : null}
            </li>
          ))}
        </ul>
        {!finished && !data.may.finish ? <p className="text-xs text-fg-muted">{t('finish-hint')}</p> : null}
      </Panel>
      <Sheet
        open={skipping !== null}
        onClose={() => setSkipping(null)}
        title={t('mark-not-applicable')}
        subtitle={skipping ? label(skipping) : undefined}
        closeLabel={tUsers('close')}
        onSubmit={submitSkip}
        footer={<SheetFooter onClose={() => setSkipping(null)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('reason')} *`} htmlFor="onb-reason" error={errors.fields.reason}>
          <Input
            id="onb-reason"
            value={reason}
            maxLength={300}
            invalid={Boolean(errors.fields.reason)}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </Sheet>
    </div>
  );
}

export function OffboardingTab({ data }: { data: Offboarding }) {
  const t = useTranslations('lifecycle');
  const tUsers = useTranslations('users');
  const router = useRouter();
  const mapError = useErrors();
  const [confirming, setConfirming] = useState<false | 'deactivate' | 'reactivate'>(false);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  // Review 06, F-18: after "Reactivate", what is still to do (account, roles, department heads).
  const [reactivated, setReactivated] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) return setErrors({ fields: { reason: tUsers('required') } });
    setBusy(true);
    try {
      await api(`/admin/employees/${data.employeeId}/${confirming === 'reactivate' ? 'reactivate' : 'deactivate-now'}`, {
        body: { version: data.version, reason: reason.trim() },
      });
      setReactivated(confirming === 'reactivate');
      setConfirming(false);
      router.refresh();
    } catch (error) {
      setErrors(mapError(error));
    } finally {
      setBusy(false);
    }
  }

  const link = (key: string) =>
    key === 'tasks' ? '/tasks' : key === 'roles' && data.userId ? `/settings/users/${data.userId}/rights` : null;
  if (data.managedElsewhere) return <Alert tone="info" title={t('managed-elsewhere')} />;
  return (
    <div className="flex flex-col gap-4" data-offboarding>
      {reactivated ? (
        <Alert tone="info" title={t('reactivated-title')}>
          {t('reactivated-next')}{' '}
          <Link href="/settings/users" className="font-medium text-fg-brand hover:underline">
            {t('reactivated-link')}
          </Link>
        </Alert>
      ) : null}
      <Panel
        title={t('offboarding')}
        actions={
          data.may.deactivateNow ? (
            <Button
              variant="destructive"
              onClick={() => {
                setReason('');
                setErrors(noErrors);
                setConfirming('deactivate');
              }}
            >
              {t('deactivate-now')}
            </Button>
          ) : data.may.reactivate ? (
            // Review 05 fixes, decision 7: the way back.
            <Button
              variant="outline"
              onClick={() => {
                setReason('');
                setErrors(noErrors);
                setConfirming('reactivate');
              }}
            >
              {t('reactivate')}
            </Button>
          ) : null
        }
      >
        {data.status === 'DEACTIVATED' ? (
          <Alert tone="info" title={t('deactivated', { date: formatDay(data.deactivatedAt?.slice(0, 10) ?? '') })} />
        ) : null}
        {data.exitDate ? (
          <dl className="divide-y divide-border">
            <FieldRow label={t('exit')}>{formatDay(data.exitDate)}</FieldRow>
            <FieldRow label={t('deactivation')}>{data.deactivationOn ? formatDay(data.deactivationOn) : '—'}</FieldRow>
            <FieldRow label={t('reminders')}>{t('reminders-value', { days: data.alertDaysBefore.join(', ') })}</FieldRow>
          </dl>
        ) : (
          <p className="text-sm text-fg-muted">{t('no-exit')}</p>
        )}
      </Panel>
      <Panel title={t('checks')}>
        <ul className="flex flex-col gap-2">
          {data.checks.map((check) => {
            const href = link(check.key);
            return (
              <li
                key={check.key}
                className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3"
                data-offboarding-check={check.key}
              >
                {check.laterStep ? (
                  <MinusCircle className="size-5 text-fg-muted" aria-hidden />
                ) : check.count ? (
                  <Circle className="size-5 text-status-warning-fg" aria-hidden />
                ) : (
                  <CheckCircle2 className="size-5 text-status-success-fg" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t(`check-${check.key}` as never)}</p>
                  <p className="text-xs text-fg-muted">
                    {check.laterStep
                      ? t('later-step', { step: check.laterStep })
                      : check.count
                        ? t('open-count', { count: check.count })
                        : t('nothing-open')}
                  </p>
                </div>
                {href && check.count ? (
                  <Link href={href} className="text-sm font-medium text-fg-brand hover:underline">
                    {t('open')}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Panel>
      <Sheet
        open={confirming !== false}
        onClose={() => setConfirming(false)}
        title={confirming === 'reactivate' ? t('reactivate') : t('deactivate-now')}
        subtitle={confirming === 'reactivate' ? t('reactivate-subtitle') : t('deactivate-now-subtitle')}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={
          <SheetFooter
            onClose={() => setConfirming(false)}
            busy={busy}
            label={confirming === 'reactivate' ? t('reactivate') : t('deactivate-now')}
          />
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('reason')} *`} htmlFor="off-reason" error={errors.fields.reason}>
          <Input
            id="off-reason"
            value={reason}
            maxLength={500}
            invalid={Boolean(errors.fields.reason)}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </Sheet>
    </div>
  );
}
