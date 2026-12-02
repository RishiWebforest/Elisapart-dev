'use client';
// ADM-24 Representation (build step 3, part 3), a tab of the employee record: the person's fixed substitute
// in their home hotel (RE-1), the representations (RE-2: started by hand for a period, ended early), what a
// substitute never gets (RE-3, AUTH-17), and the way to a sensitive right for a time (RE-5: the existing
// individual rights, with an end date and a reason).
import type { RepresentationPage } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { noErrors, SheetFooter } from '@/components/admin/form';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Switch } from '@/components/admin/switch';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Field } from '@/components/ui/label';
import { PickerField } from '@/components/ui/picker';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDateTime, formatDay, startOfBerlinDay, todayInBerlin } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

const TONE: Record<RepresentationPage['representations'][number]['status'], BadgeTone> = {
  SCHEDULED: 'info',
  ACTIVE: 'success',
  ENDED: 'neutral',
  CANCELLED: 'neutral',
};

/** A day as the start of that day in Berlin (00:00), or now for today. */
const startOf = (day: string) => (day <= todayInBerlin() ? new Date().toISOString() : startOfBerlinDay(day).toISOString());
/** The end of a last day: the start of the next day in Berlin. */
const endOf = (day: string) => {
  const next = new Date(`${day}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return startOfBerlinDay(next.toISOString().slice(0, 10)).toISOString();
};

export function RepresentationTab({ data }: { data: RepresentationPage }) {
  const t = useTranslations('representation');
  const tUsers = useTranslations('users');
  const tCommon = useTranslations('common');
  const tEmployees = useTranslations('employees');
  const tPick = useTranslations('pickers');
  const router = useRouter();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [sheet, setSheet] = useState<null | 'fixed' | 'start' | 'extend'>(null);
  // Review 06, F-15 (decision 9): the representation that gets a later end.
  const [extending, setExtending] = useState<{ id: string; version: number } | null>(null);
  const [person, setPerson] = useState<{ id: string; label: string } | null>(null);
  const [from, setFrom] = useState(todayInBerlin());
  const [until, setUntil] = useState('');
  const [covers, setCovers] = useState(true);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [requestId, setRequestId] = useState('');

  function open(kind: 'fixed' | 'start') {
    setPerson(kind === 'start' && data.fixed ? { id: data.fixed.substitute.userId, label: data.fixed.substitute.name } : null);
    setFrom(todayInBerlin());
    setUntil('');
    setCovers(true);
    setErrors(noErrors);
    setRequestId(newId());
    setSheet(kind);
  }

  async function send(path: string, body: unknown, method = 'POST', inSheet = true) {
    setBusy(true);
    setProblem(null);
    try {
      await api(path, { method, body });
      setSheet(null);
      router.refresh();
    } catch (error) {
      const mapped = hrErrors(error, say, shared);
      const text =
        error && typeof error === 'object' && 'code' in error && error.code === 'SUBSTITUTE_NOT_IN_HOTEL'
          ? t('not-in-hotel')
          : mapped.fields.principalUserId
            ? t('principal-not-in-hotel')
            : null;
      if (inSheet) setErrors(text ? { form: text, fields: {} } : mapped);
      else setProblem(text ?? mapped.form ?? tUsers('error'));
    } finally {
      setBusy(false);
    }
  }

  function openExtend(row: { id: string; version: number }) {
    setExtending({ id: row.id, version: row.version });
    setUntil('');
    setErrors(noErrors);
    setSheet('extend');
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (sheet === 'extend') {
      if (!until) return setErrors({ fields: { endsAt: tUsers('required') } });
      if (extending) void send(`/admin/representations/${extending.id}/extend`, { version: extending.version, endsAt: endOf(until) });
      return;
    }
    if (!person && (sheet === 'fixed' || !data.fixed)) fields.substituteUserId = tUsers('required');
    if (!from) fields.validFrom = tUsers('required');
    // Decision 14: a representation has an end.
    if (sheet === 'start' && !until) fields.endsAt = tUsers('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    if (sheet === 'fixed') {
      void send(
        `/admin/fixed-substitutes/${requestId}`,
        { employeeId: data.employeeId, substituteUserId: person?.id, validFrom: from, coversTasksAndApprovals: covers },
        'PUT',
      );
    } else {
      void send(
        `/admin/representations/${requestId}`,
        { employeeId: data.employeeId, substituteUserId: person?.id ?? null, startsAt: startOf(from), endsAt: until ? endOf(until) : null },
        'PUT',
      );
    }
  }

  if (!data.principal) return <Alert tone="info" title={t('no-account')} />;
  // F-22: kept in the person's home hotel; a reader who does not see it gets no actions here.
  if (data.managedElsewhere) return <Alert tone="info" title={t('managed-elsewhere')} />;
  // F-36: an entry that has not started, or was set today, can be withdrawn.
  const withdrawable = data.fixed !== null && data.fixed.validFrom >= todayInBerlin();
  const running = data.representations.some((row) => row.status === 'ACTIVE' || row.status === 'SCHEDULED');
  return (
    <div className="flex flex-col gap-4" data-representation>
      {problem ? <Alert tone="danger" title={problem} /> : null}
      <Panel
        title={t('fixed')}
        actions={
          data.may.manage ? (
            <Button variant="outline" size="small" onClick={() => open('fixed')}>
              {data.fixed ? tCommon('change') : t('set-fixed')}
            </Button>
          ) : null
        }
      >
        {data.fixed ? (
          <dl className="divide-y divide-border">
            <FieldRow label={t('substitute')}>{data.fixed.substitute.name}</FieldRow>
            <FieldRow label={t('since')}>{formatDay(data.fixed.validFrom)}</FieldRow>
            <FieldRow label={t('covers')}>{data.fixed.coversTasksAndApprovals ? t('covers-yes') : t('covers-no')}</FieldRow>
            {data.may.manage && withdrawable && data.fixed ? (
              <div className="py-3">
                <Button
                  variant="ghost"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    data.fixed &&
                    void send(
                      `/admin/fixed-substitutes/${data.fixed.id}/end`,
                      { version: data.fixed.version, validTo: data.fixed.validFrom },
                      'POST',
                      false,
                    )
                  }
                >
                  {t('withdraw')}
                </Button>
              </div>
            ) : null}
          </dl>
        ) : (
          <p className="text-sm text-fg-muted">{t('no-fixed')}</p>
        )}
      </Panel>

      <Panel
        title={t('representations')}
        actions={
          data.may.manage && !running ? (
            <Button size="small" onClick={() => open('start')}>
              {t('start')}
            </Button>
          ) : null
        }
      >
        {data.representations.length === 0 ? <p className="text-sm text-fg-muted">{t('none')}</p> : null}
        <ul className="flex flex-col gap-2">
          {data.representations.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3"
              data-representation-row
            >
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {row.substitute.name}
                  <Badge tone={TONE[row.status]}>{t(`status-${row.status.toLowerCase()}` as never)}</Badge>
                </p>
                <p className="text-xs text-fg-muted">
                  {t('period', {
                    from: formatDateTime(new Date(row.startsAt)),
                    until: row.endsAt ? formatDateTime(new Date(row.endsAt)) : t('open-end'),
                  })}
                  {row.takenOver > 0 ? ` · ${t('taken-over', { count: row.takenOver })}` : ''}
                </p>
              </div>
              {data.may.manage && (row.status === 'ACTIVE' || row.status === 'SCHEDULED') ? (
                <>
                  <Button variant="ghost" size="small" disabled={busy} onClick={() => openExtend(row)}>
                    {t('extend')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={busy}
                    onClick={() => void send(`/admin/representations/${row.id}/end`, { version: row.version }, 'POST', false)}
                  >
                    {row.status === 'ACTIVE' ? t('end') : t('cancel')}
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={t('scope')}>
        <p className="text-sm">{t('scope-text')}</p>
        <ul className="flex flex-wrap gap-2">
          {data.excluded.map((area) => (
            <li key={area}>
              <Badge tone="neutral">{t(`excluded-${area}` as never)}</Badge>
            </li>
          ))}
        </ul>
        {data.may.sensitiveGrant ? (
          <p className="text-sm">
            {t('sensitive-text')}{' '}
            <Link href={`/settings/users/${data.principal.userId}/rights`} className="font-medium text-fg-brand hover:underline">
              {t('sensitive-link')}
            </Link>
          </p>
        ) : null}
      </Panel>

      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet === 'fixed' ? t('set-fixed') : sheet === 'extend' ? t('extend') : t('start')}
        subtitle={sheet === 'fixed' ? t('fixed-subtitle') : sheet === 'extend' ? t('extend-subtitle') : t('start-subtitle')}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={() => setSheet(null)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet === 'extend' ? (
          <Field label={`${t('new-end')} *`} htmlFor="rep-new-end" error={errors.fields.endsAt} hint={t('extend-hint')}>
            <DateField id="rep-new-end" value={until} onChange={setUntil} />
          </Field>
        ) : null}
        {sheet === 'extend' ? null : (
          <>
            <Field label={`${t('substitute')} *`} htmlFor="rep-person" error={errors.fields.substituteUserId}>
              <PickerField
                id="rep-person"
                value={person}
                invalid={Boolean(errors.fields.substituteUserId)}
                title={tPick('choose-person')}
                searchLabel={tPick('search-name-email')}
                load={async (q) => {
                  const params = new URLSearchParams();
                  if (q) params.set('q', q);
                  const rows = await api<Array<{ userId: string; name: string }>>(
                    `/admin/employees/${data.employeeId}/substitute-candidates?${params.toString()}`,
                  );
                  return { items: rows.map((row) => ({ id: row.userId, label: row.name })), nextCursor: null };
                }}
                onChange={(item) => setPerson(item ? { id: item.id, label: item.label } : null)}
              />
            </Field>
            <Field
              label={`${sheet === 'fixed' ? t('since') : t('from')} *`}
              htmlFor="rep-from"
              error={errors.fields.validFrom ?? errors.fields.startsAt}
            >
              <DateField id="rep-from" value={from} onChange={setFrom} />
            </Field>
            {sheet === 'start' ? (
              <Field label={`${t('until')} *`} htmlFor="rep-until" error={errors.fields.endsAt} hint={t('until-hint')}>
                <DateField id="rep-until" value={until} onChange={setUntil} />
              </Field>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium">{t('covers')}</span>
                <Switch checked={covers} label={t('covers')} onChange={setCovers} />
              </div>
            )}
          </>
        )}
      </Sheet>
    </div>
  );
}
