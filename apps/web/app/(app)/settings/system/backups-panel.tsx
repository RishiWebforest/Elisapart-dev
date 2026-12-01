'use client';
// SA-16, the backups and restore tests of System status (slice 2h part 3; BK-2 to BK-5, decisions D-9,
// D-10). The portal shows what the hosting side reported: the last successful database and document
// backup, a failed or overdue one as a banner; and the restore tests recorded by hand, with the day the
// next one is due and "Record restore test". Nothing here starts a backup: it is started where it runs.
import type { BackupKindStatus, BackupStatus } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { Choices, noErrors, selectClass, SheetFooter, textareaClass } from '@/components/admin/form';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { isDay } from '@/lib/day-input';
import { formatDateTime, formatDay, todayInBerlin } from '@/lib/format';
import { newId } from '@/lib/ids';
import { formatSize } from '@/lib/upload';

type Translate = ReturnType<typeof useTranslations<'status'>>;

/** The three tiles of the frame: the last successful backup of each kind, and the last restore test. */
export function backupTiles(backups: BackupStatus, t: Translate): { label: string; value: string; tone: boolean }[] {
  const kind = (status: BackupKindStatus) => ({
    value: status.lastSuccessAt ? formatDateTime(new Date(status.lastSuccessAt)) : t('none-reported'),
    tone: status.state === 'FAILED' || status.state === 'OVERDUE',
  });
  return [
    { label: t('tile-database-backup'), ...kind(backups.database) },
    { label: t('tile-files-backup'), ...kind(backups.files) },
    {
      label: t('tile-restore-test'),
      value: backups.restoreTest.last ? formatDay(backups.restoreTest.last.performedOn) : t('none-recorded'),
      tone: ['DUE', 'DUE_SOON', 'FAILED'].includes(backups.restoreTest.state),
    },
  ];
}

/** BK-3, BK-5: a failed or overdue backup, and a restore test that is coming up or due. */
export function BackupBanners({ backups, viewing, onRecord }: { backups: BackupStatus; viewing: boolean; onRecord: () => void }) {
  const t = useTranslations('status');
  const lastValid = (status: BackupKindStatus) =>
    status.lastSuccessAt ? t('backup-last-valid', { time: formatDateTime(new Date(status.lastSuccessAt)) }) : t('backup-no-valid');
  const restore = backups.restoreTest;
  return (
    <>
      {[backups.database, backups.files].map((status) =>
        status.state === 'FAILED' && status.lastRun ? (
          <Alert key={status.kind} tone="danger" title={t('backup-failed-title')}>
            <span data-backup-banner={status.kind}>
              {t('backup-failed-text', {
                kind: status.kind,
                time: formatDateTime(new Date(status.lastRun.finishedAt)),
                reason: status.lastRun.error ? ` (${status.lastRun.error})` : '',
                last: lastValid(status),
              })}
            </span>
          </Alert>
        ) : status.state === 'OVERDUE' ? (
          <Alert key={status.kind} tone="warning" title={t('backup-overdue-title', { kind: status.kind })}>
            <span data-backup-banner={status.kind}>{t('backup-overdue-text', { hours: status.maxAgeHours, last: lastValid(status) })}</span>
          </Alert>
        ) : null,
      )}
      {restore.state === 'FAILED' && restore.last ? (
        // BK-7: the last restore test failed: the backups may not be usable.
        <Alert tone="danger" title={t('restore-failed-title')}>
          <div className="flex flex-col items-start gap-2" data-restore-banner="FAILED">
            <span>{t('restore-failed-text', { date: formatDay(restore.last.performedOn) })}</span>
            {viewing ? null : (
              <Button size="small" variant="outline" onClick={onRecord}>
                {t('record-restore-test')}
              </Button>
            )}
          </div>
        </Alert>
      ) : null}
      {restore.dueOn && (restore.state === 'DUE' || restore.state === 'DUE_SOON') ? (
        <Alert tone="warning" title={restore.state === 'DUE' ? t('restore-due-title') : t('restore-soon-title')}>
          <div className="flex flex-col items-start gap-2" data-restore-banner={restore.state}>
            <span>
              {restore.last
                ? t('restore-due-text', {
                    last: formatDay(restore.last.performedOn),
                    days: restore.intervalDays,
                    date: formatDay(restore.dueOn),
                  })
                : t('restore-first-text', { days: restore.intervalDays, date: formatDay(restore.dueOn) })}
            </span>
            {viewing ? null : (
              <Button size="small" variant="outline" onClick={onRecord}>
                {t('record-restore-test')}
              </Button>
            )}
          </div>
        </Alert>
      ) : null}
    </>
  );
}

export function BackupsPanel({ backups, viewing, onRecord }: { backups: BackupStatus; viewing: boolean; onRecord: () => void }) {
  const t = useTranslations('status');
  const locale = useLocale();
  const state = (status: BackupKindStatus) =>
    status.state === 'OK' ? (
      <Badge tone="success">{t('backup-state-ok')}</Badge>
    ) : status.state === 'FAILED' ? (
      <Badge tone="danger">{t('backup-state-failed')}</Badge>
    ) : status.state === 'OVERDUE' ? (
      <Badge tone="warning">{t('backup-state-overdue')}</Badge>
    ) : (
      <Badge tone="neutral">{t('backup-state-none')}</Badge>
    );
  const restore = backups.restoreTest;
  return (
    <Panel
      title={t('backups-title')}
      actions={
        viewing ? null : (
          <Button variant="outline" onClick={onRecord}>
            {t('record-restore-test')}
          </Button>
        )
      }
    >
      <ul className="flex flex-col gap-2">
        {[backups.database, backups.files].map((status) => (
          <li
            key={status.kind}
            data-backup={status.kind}
            className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
          >
            <div className="min-w-0 flex-1">
              <p className="font-medium">{status.kind === 'DATABASE' ? t('backup-database') : t('backup-files')}</p>
              <p className="text-xs break-words text-fg-muted">
                {status.lastSuccessAt
                  ? t('backup-last-success', { time: formatDateTime(new Date(status.lastSuccessAt)) })
                  : t('backup-no-valid')}
                {status.lastRun?.state === 'SUCCEEDED' && status.lastRun.sizeBytes !== null
                  ? ` · ${formatSize(status.lastRun.sizeBytes, locale)}`
                  : ''}
                {status.lastRun?.state === 'SUCCEEDED' && status.lastRun.location ? ` · ${status.lastRun.location}` : ''}
                {` · ${t('backup-expected', { hours: status.maxAgeHours })}`}
              </p>
            </div>
            {state(status)}
          </li>
        ))}
      </ul>
      <h3 className="text-sm font-semibold">{t('restore-tests')}</h3>
      {restore.recent.length === 0 ? <p className="text-sm text-fg-muted">{t('restore-none')}</p> : null}
      <ul className="flex flex-col gap-2 empty:hidden" data-testid="restore-tests">
        {restore.recent.map((test) => (
          <li key={test.id} className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {formatDay(test.performedOn)} · {test.backup}
              </p>
              <p className="text-xs break-words text-fg-muted">
                {test.performedBy}
                {test.notes ? ` · ${test.notes}` : ''}
              </p>
            </div>
            <Badge tone={test.result === 'PASSED' ? 'success' : 'danger'}>
              {test.result === 'PASSED' ? t('restore-passed') : t('restore-failed')}
            </Badge>
          </li>
        ))}
      </ul>
      {restore.dueOn ? (
        <p className="text-sm" data-testid="restore-next">
          {restore.state === 'FAILED' ? t('restore-next-now') : t('restore-next', { date: formatDay(restore.dueOn) })}
        </p>
      ) : null}
      <p className="text-xs text-fg-muted">{t('backups-note')}</p>
    </Panel>
  );
}

const OTHER = 'other';

/** BK-4: "Record restore test": the day, which backup, the result, notes. The due day is worked out. */
export function RestoreTestSheet({ open, onClose, backups }: { open: boolean; onClose: () => void; backups: BackupStatus }) {
  const t = useTranslations('status');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const options = backups.restoreTest.backups;
  const [form, setForm] = useState({
    day: todayInBerlin(),
    backup: options[0]?.id ?? OTHER,
    description: '',
    result: 'PASSED' as 'PASSED' | 'FAILED',
    notes: '',
  });
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!isDay(form.day) || form.day > todayInBerlin()) fields.day = t('restore-day-invalid');
    if (form.backup === OTHER && !form.description.trim()) fields.description = t('restore-required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    try {
      await api(`/system/restore-tests/${newId()}`, {
        method: 'PUT',
        body: {
          performedOn: form.day,
          backupRunId: form.backup === OTHER ? null : form.backup,
          backupDescription: form.backup === OTHER ? form.description.trim() : null,
          result: form.result,
          notes: form.notes.trim() || null,
        },
      });
      onClose();
      router.refresh();
    } catch (error) {
      setErrors({
        form: error instanceof ApiError && error.code === 'VALIDATION_ERROR' ? t('restore-day-invalid') : t('error'),
        fields: {},
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('record-restore-test')}
      closeLabel={tCommon('close')}
      onSubmit={(event) => void submit(event)}
      footer={<SheetFooter onClose={onClose} busy={busy} label={t('restore-record')} />}
    >
      {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
      <Field label={`${t('restore-day')} *`} htmlFor="restore-day" error={errors.fields.day}>
        <DateField id="restore-day" value={form.day} max={todayInBerlin()} onChange={(value) => setForm({ ...form, day: value })} />
      </Field>
      <Field label={`${t('restore-backup')} *`} htmlFor="restore-backup">
        <select
          id="restore-backup"
          className={selectClass}
          value={form.backup}
          onChange={(e) => setForm({ ...form, backup: e.target.value })}
        >
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
          <option value={OTHER}>{t('restore-backup-other')}</option>
        </select>
      </Field>
      {form.backup === OTHER ? (
        <Field label={`${t('restore-backup-description')} *`} htmlFor="restore-description" error={errors.fields.description}>
          <Input
            id="restore-description"
            value={form.description}
            maxLength={200}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </Field>
      ) : null}
      <Choices legend={`${t('restore-result')} *`}>
        {(['PASSED', 'FAILED'] as const).map((value) => (
          <label key={value} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="restore-result"
              className="size-4 accent-[var(--color-primary)]"
              checked={form.result === value}
              onChange={() => setForm({ ...form, result: value })}
            />
            {value === 'PASSED' ? t('restore-passed') : t('restore-failed')}
          </label>
        ))}
      </Choices>
      <Field label={t('restore-notes')} htmlFor="restore-notes" hint={t('restore-notes-hint')}>
        <textarea
          id="restore-notes"
          className={textareaClass}
          rows={3}
          maxLength={2000}
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />
      </Field>
      <p className="text-xs text-fg-muted">{t('restore-sheet-note', { days: backups.restoreTest.intervalDays })}</p>
    </Sheet>
  );
}
