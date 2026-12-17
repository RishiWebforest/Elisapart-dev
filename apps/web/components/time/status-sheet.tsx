'use client';
// The sheet behind "Setzen" (EMP-04; no frame, part 2 plan): "Außer Haus" with a note, the expected return and who
// may see them (leadership only unless "all" is chosen, D-6), or a temporary status from the list `presence-status`
// with an optional end (T-13). A time is typed as HH:MM (U-11) and means its next occurrence: a return at 00:30 typed
// at 22:00 is tomorrow (`nextClockTime`), and the sheet says so. With `employeeId` it sets the status for someone else (T-14, ADM-07).
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Choices, checkClass, textareaClass } from '@/components/admin/form';
import { ValuePickerField } from '@/components/masterdata/value-picker';
import { Alert } from '@/components/ui/alert';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { isClock } from '@/lib/day-input';
import { formatTime, nextClockTime } from '@/lib/format';
import { newId } from '@/lib/ids';

export type StatusSheetKind = 'OUT_OF_HOUSE' | 'TEMPORARY';
type Visibility = 'ALL_EMPLOYEES' | 'LEADERSHIP_ONLY';
type FieldKey = 'note' | 'return' | 'label' | 'end';

const NOTE_MAX = 200;

export function StatusSheet({
  kind,
  unitId,
  employeeId,
  title,
  onClose,
  onDone,
}: {
  kind: StatusSheetKind;
  unitId: string;
  /** Set for someone else (T-14): the admin route, with the person. */
  employeeId?: string;
  title: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('time');
  const tCommon = useTranslations('common');
  const formId = useId();
  // The id of this status, made when the sheet opens: sent again unchanged after a lost answer (X-19).
  const id = useRef(newId());
  const [note, setNote] = useState('');
  const [back, setBack] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('LEADERSHIP_ONLY');
  const [label, setLabel] = useState<{ id: string; label: string } | null>(null);
  const [end, setEnd] = useState('');
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const clockHint = (value: string, empty: string) => {
    if (!isClock(value)) return empty;
    const next = nextClockTime(value);
    return next.tomorrow ? t('tomorrow-at', { time: formatTime(next.at) }) : empty;
  };

  const submit = async () => {
    const found: Partial<Record<FieldKey, string>> = {};
    const time = kind === 'OUT_OF_HOUSE' ? back : end;
    if (time !== '' && !isClock(time)) found[kind === 'OUT_OF_HOUSE' ? 'return' : 'end'] = t('error-time-format');
    if (kind === 'TEMPORARY' && !label) found.label = t('error-label-required');
    if (kind === 'OUT_OF_HOUSE' && note.length > NOTE_MAX) found.note = t('error-note-length', { max: NOTE_MAX });
    setErrors(found);
    setProblem(null);
    if (Object.keys(found).length > 0) return;
    const moment = time ? nextClockTime(time).at.toISOString() : null;
    const body =
      kind === 'OUT_OF_HOUSE'
        ? { unitId, kind, note: note.trim() || null, expectedReturnAt: moment, visibility }
        : { unitId, kind, labelValueId: label?.id ?? null, endsAt: moment };
    setBusy(true);
    try {
      await api(employeeId ? `/admin/time/status/${id.current}` : `/time/status/${id.current}`, {
        method: 'PUT',
        body: employeeId ? { ...body, employeeId } : body,
      });
      onDone();
    } catch (error) {
      if (!(error instanceof ApiError)) setProblem(t('error-no-connection'));
      else if (error.code === 'VALIDATION_ERROR') {
        const next: Partial<Record<FieldKey, string>> = {};
        for (const detail of error.details) {
          if (detail.field === 'note') next.note = t('error-note-length', { max: NOTE_MAX });
          else if (detail.field === 'expectedReturnAt') next.return = t('error-after-now');
          else if (detail.field === 'endsAt') next.end = t('error-after-now');
          else if (detail.field === 'labelValueId')
            next.label = detail.code === 'required' ? t('error-label-required') : t('error-label-not-usable');
        }
        if (Object.keys(next).length > 0) setErrors(next);
        else setProblem(t('error-generic'));
      } else if (error.code === 'NOT_IN_SERVICE') setProblem(t(employeeId ? 'error-person-not-in-service' : 'error-not-in-service'));
      else setProblem(t(error.code === 'PERMISSION_DENIED' ? 'error-permission' : 'error-generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={title}
      subtitle={kind === 'OUT_OF_HOUSE' ? t('out-of-house-sheet-hint') : t('with-end-time-returns-to')}
      closeLabel={tCommon('close')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy}>
            {t('set-status')}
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
          void submit();
        }}
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        {kind === 'OUT_OF_HOUSE' ? (
          <>
            <Field label={t('note-optional')} htmlFor={`${formId}-note`} error={errors.note} hint={t('note-hint', { max: NOTE_MAX })}>
              <textarea
                id={`${formId}-note`}
                className={textareaClass}
                rows={2}
                maxLength={NOTE_MAX}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                aria-invalid={errors.note ? true : undefined}
              />
            </Field>
            <Field
              label={t('expected-return')}
              htmlFor={`${formId}-return`}
              error={errors.return}
              hint={clockHint(back, t('expected-return-hint'))}
            >
              <TimeField id={`${formId}-return`} value={back} onChange={setBack} invalid={Boolean(errors.return)} />
            </Field>
            <Choices legend={t('who-sees-note')}>
              {(['LEADERSHIP_ONLY', 'ALL_EMPLOYEES'] as const).map((value) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={`${formId}-visibility`}
                    className={checkClass}
                    checked={visibility === value}
                    onChange={() => setVisibility(value)}
                  />
                  {t(value === 'ALL_EMPLOYEES' ? 'visible-all' : 'visible-leadership')}
                </label>
              ))}
            </Choices>
          </>
        ) : (
          <>
            <Field label={t('status-label')} htmlFor={`${formId}-label`} error={errors.label}>
              <ValuePickerField
                id={`${formId}-label`}
                listKey="presence-status"
                unitId={unitId}
                value={label}
                onChange={(item) => setLabel(item ? { id: item.id, label: item.label } : null)}
                title={t('status-label')}
                invalid={Boolean(errors.label)}
              />
            </Field>
            <Field label={t('ends-at')} htmlFor={`${formId}-end`} error={errors.end} hint={clockHint(end, t('ends-at-hint'))}>
              <TimeField id={`${formId}-end`} value={end} onChange={setEnd} invalid={Boolean(errors.end)} />
            </Field>
          </>
        )}
      </form>
    </BottomSheet>
  );
}
