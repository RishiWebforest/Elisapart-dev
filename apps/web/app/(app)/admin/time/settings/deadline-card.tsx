'use client';
// ADM-18's card "Bestätigungsfrist Dienstplan" (frame 208:36056, drawer 208:37338; build step 6, part 4, T-47, D-9):
// Central's deadline and the hotel's own where it set a stricter one. "Abweichung ändern" opens the drawer: Central's
// default, or the hotel's override (only stricter; the server checks it). From the next publication; running deadlines
// stay.
import type { DeadlineCard as Card } from '@elisapart/core';
import { CalendarClock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { selectClass, SheetFooter } from '@/components/admin/form';
import { ListRow } from '@/components/admin/list-row';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';

type Mode = Card['central']['mode'];
const MAX_HOURS = 336;

export function DeadlineCard({ hotel, deadline, mayEdit }: { hotel: { id: string; name: string }; deadline: Card; mayEdit: boolean }) {
  const t = useTranslations('timesettings');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useState(false);
  const [mode, setMode] = useState<Mode>('HOURS_BEFORE_SHIFT');
  const [hours, setHours] = useState('');
  const [errors, setErrors] = useState<{ hours?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const text = (d: Card['central']) =>
    d.mode === 'BEFORE_SHIFT_START' ? t('deadline-before-start') : t('deadline-hours-before', { hours: d.hours });
  // A stricter value: a number of hours is stricter than "before the shift starts"; more hours are stricter.
  const minHours = deadline.central.mode === 'HOURS_BEFORE_SHIFT' ? deadline.central.hours : 1;

  function edit() {
    const current = deadline.hotel ?? deadline.central;
    setOwn(deadline.hotel !== null);
    setMode(deadline.hotel ? deadline.hotel.mode : 'HOURS_BEFORE_SHIFT');
    setHours(String(current.mode === 'HOURS_BEFORE_SHIFT' ? current.hours : Math.max(minHours, deadline.central.hours)));
    setErrors({});
    setOpen(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const count = Number(hours);
    if (own && mode === 'HOURS_BEFORE_SHIFT' && (!Number.isInteger(count) || count < minHours || count > MAX_HOURS))
      return setErrors({ hours: t('deadline-hours-range', { min: minHours, max: MAX_HOURS }) });
    setBusy(true);
    setErrors({});
    try {
      await api('/admin/time/deadline', {
        method: 'PUT',
        body: own
          ? { unitId: hotel.id, mode, ...(mode === 'HOURS_BEFORE_SHIFT' ? { hours: count } : {}) }
          : { unitId: hotel.id, central: true },
      });
      setOpen(false);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SETTING_POLICY_VIOLATION') setErrors({ form: t('deadline-only-stricter') });
      else setErrors({ form: t('deadline-failed') });
    } finally {
      setBusy(false);
    }
  }

  const segment = (active: boolean) =>
    cn('rounded-md px-3 py-2 text-sm font-medium', active ? 'bg-status-active-bg text-status-active-fg' : 'text-fg hover:bg-muted');

  return (
    <Panel title={t('roster-acknowledgment-deadline')}>
      <p className="text-xs text-fg-muted">{t('deadline-intro', { central: text(deadline.central) })}</p>
      <ul className="flex flex-col gap-3">
        <ListRow
          data-deadline={deadline.hotel ? 'hotel' : 'central'}
          icon={<CalendarClock />}
          title={t('deadline-of-hotel', { hotel: hotel.name, deadline: text(deadline.effective) })}
          meta={deadline.hotel ? t('deadline-override-of', { central: text(deadline.central) }) : t('central-default')}
          action={
            mayEdit ? (
              <Button variant="ghost" size="small" onClick={edit}>
                {t('change-override')}
              </Button>
            ) : undefined
          }
        />
      </ul>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('deadline-sheet-title')}
        subtitle={t('deadline-sheet-subtitle', { hotel: hotel.name })}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void save(event)}
        footer={<SheetFooter onClose={() => setOpen(false)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <div role="radiogroup" aria-label={t('deadline-sheet-title')} className="flex gap-2">
          <button type="button" role="radio" aria-checked={!own} className={segment(!own)} onClick={() => setOwn(false)}>
            {t('central-default')}
          </button>
          <button type="button" role="radio" aria-checked={own} className={segment(own)} onClick={() => setOwn(true)}>
            {t('hotel-override')}
          </button>
        </div>
        {own ? (
          <>
            <Field label={t('deadline')} htmlFor="deadline-mode">
              <select id="deadline-mode" className={selectClass} value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                {deadline.central.mode === 'BEFORE_SHIFT_START' ? (
                  <option value="BEFORE_SHIFT_START">{t('deadline-before-start')}</option>
                ) : null}
                <option value="HOURS_BEFORE_SHIFT">{t('deadline-hours-option')}</option>
              </select>
            </Field>
            {mode === 'HOURS_BEFORE_SHIFT' ? (
              <Field
                label={t('deadline-hours')}
                htmlFor="deadline-hours"
                error={errors.hours}
                hint={t('deadline-hours-range', { min: minHours, max: MAX_HOURS })}
              >
                <Input
                  id="deadline-hours"
                  type="number"
                  inputMode="numeric"
                  min={minHours}
                  max={MAX_HOURS}
                  value={hours}
                  invalid={Boolean(errors.hours)}
                  onChange={(event) => setHours(event.target.value)}
                />
              </Field>
            ) : null}
            <Alert tone="info" title={t('override-of-the-central-default')}>
              {t('deadline-applies', { hotel: hotel.name })}
            </Alert>
          </>
        ) : (
          <Alert tone="info" title={t('central-default')}>
            {t('deadline-central-applies', { central: text(deadline.central) })}
          </Alert>
        )}
      </Sheet>
    </Panel>
  );
}
