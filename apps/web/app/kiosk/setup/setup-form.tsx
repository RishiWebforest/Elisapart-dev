'use client';
// KIO-03 Setup, signed in on the phone (frames 82:4103, 82:5039 for the fields): the hotel, the phone's name, the
// idle return and the language, and the phone it replaces, if any. Saving makes this phone a reception phone; the
// server sets its key and ends the session here (T-1, T-2), and the page shows the registered card.
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { selectClass } from '@/components/admin/form';
import { KioskFrame } from '@/components/kiosk/kiosk-frame';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { newId } from '@/lib/ids';

interface Hotel {
  unitId: string;
  name: string;
  phones: { id: string; name: string }[];
}

/** The choices for the idle return; the server accepts 5 to 120 seconds. */
const IDLE_CHOICES = [10, 15, 20, 30, 45, 60, 90, 120];
const DEFAULT_IDLE = 20;
const LANGUAGES = [
  { code: 'de', label: 'german' },
  { code: 'en', label: 'english' },
] as const;

export function KioskSetupForm({ hotels }: { hotels: Hotel[] }) {
  const t = useTranslations('kiosk');
  const locale = useLocale();
  // One id for this page: sent again unchanged, so a second press registers nothing twice (X-19).
  const [id] = useState(newId);
  const [unitId, setUnitId] = useState(hotels[0]?.unitId ?? '');
  const [name, setName] = useState('');
  const [idle, setIdle] = useState(DEFAULT_IDLE);
  const [language, setLanguage] = useState(LANGUAGES.some((l) => l.code === locale) ? locale : 'de');
  const [replaces, setReplaces] = useState('');
  const [busy, setBusy] = useState(false);
  const [nameError, setNameError] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | null>(null);
  const hotel = hotels.find((h) => h.unitId === unitId);
  const frame = { hotel: 'ELISAPART', terminal: t('title'), footer: t('staff-only') };

  if (hotels.length === 0)
    return (
      <KioskFrame {...frame} className="justify-center">
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-6 text-center">
          <h1 className="text-lg font-semibold text-fg">{t('not-allowed')}</h1>
          <p className="text-sm text-fg-muted">{t('not-allowed-text')}</p>
        </div>
      </KioskFrame>
    );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setNameError(undefined);
    setProblem(null);
    if (name.trim().length === 0 || name.trim().length > 60) {
      setNameError(t('name-length'));
      return;
    }
    setBusy(true);
    try {
      await api(`/kiosk/devices/${id}`, {
        body: { unitId, name: name.trim(), idleReturnSeconds: idle, displayLocale: language, replacesDeviceId: replaces || null },
      });
      // A full load on purpose: the phone now has its key and no session; the server shows the registered card.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/kiosk/setup');
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.details[0]?.field === 'name')
        setNameError(t('name-length'));
      else if (error instanceof ApiError && error.code === 'MODULE_DISABLED') setProblem(t('module-off'));
      else if (error instanceof ApiError && error.code === 'INVALID_STATE') setProblem(t('already-replaced'));
      else setProblem(t('something-went-wrong'));
    }
  }

  return (
    <KioskFrame {...frame}>
      <form
        onSubmit={(event) => void submit(event)}
        className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-6"
        noValidate
      >
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold text-fg">{t('set-up-title')}</h1>
          <p className="text-sm text-fg-muted">{t('set-up-intro')}</p>
        </div>
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <Field label={t('hotel')} htmlFor="kiosk-hotel">
          <select
            id="kiosk-hotel"
            className={selectClass}
            value={unitId}
            onChange={(event) => {
              setUnitId(event.target.value);
              setReplaces('');
            }}
          >
            {hotels.map((h) => (
              <option key={h.unitId} value={h.unitId}>
                {h.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('device-name')} htmlFor="kiosk-name" error={nameError} hint={t('name-hint')}>
          <Input
            id="kiosk-name"
            value={name}
            maxLength={60}
            invalid={Boolean(nameError)}
            aria-describedby={nameError ? 'kiosk-name-error' : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label={t('return-to-pin-entry-after')} htmlFor="kiosk-idle">
          <select id="kiosk-idle" className={selectClass} value={idle} onChange={(event) => setIdle(Number(event.target.value))}>
            {IDLE_CHOICES.map((seconds) => (
              <option key={seconds} value={seconds}>
                {t('seconds', { count: seconds })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('device-language')} htmlFor="kiosk-language">
          <select id="kiosk-language" className={selectClass} value={language} onChange={(event) => setLanguage(event.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {t(l.label)}
              </option>
            ))}
          </select>
        </Field>
        {hotel && hotel.phones.length > 0 ? (
          <Field label={t('replaces')} htmlFor="kiosk-replaces" hint={replaces ? t('replaces-hint') : undefined}>
            <select id="kiosk-replaces" className={selectClass} value={replaces} onChange={(event) => setReplaces(event.target.value)}>
              <option value="">{t('replaces-none')}</option>
              {hotel.phones.map((phone) => (
                <option key={phone.id} value={phone.id}>
                  {phone.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Button type="submit" size="large" disabled={busy}>
          {t('register')}
        </Button>
      </form>
    </KioskFrame>
  );
}
