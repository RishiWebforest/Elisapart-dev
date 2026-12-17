'use client';
// ADM-18 Time settings, part 1 (frame 208:36056; cards "Rezeptionsgeräte" 225:34462 and "PIN-Verwaltung" 208:36588).
// Reception phones (T-1, T-2): each with when it was registered, when it was last active, its language and idle
// return; an active phone is changed (name, idle return, language) or revoked here, and a new one is registered on the
// phone itself (KIO-03). PINs (T-3): the hotel's people, each with whether a PIN is active; a new PIN is shown once.
// Part 2: the tab "Einstellungen" of "Zeit & Abwesenheiten", beside the live board (ADM-07).
import type { KioskDeviceView, PinList } from '@elisapart/core';
import { User } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge } from '@/components/admin/badge';
import { selectClass, SheetFooter } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListRow } from '@/components/admin/list-row';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { DEVICE_LANGUAGES, idleChoicesWith } from '@/components/kiosk/device-choices';
import { AssignPin } from '@/components/time/assign-pin';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

interface Form {
  name: string;
  idleReturnSeconds: number;
  displayLocale: string;
}

export function TimeSettingsPage({
  hotel,
  devices,
  pins,
  tabs,
}: {
  hotel: { id: string; name: string } | null;
  /** The tab row of "Zeit & Abwesenheiten" (part 2). */
  tabs?: ReactNode;
  /** Null: the reader does not manage reception phones in this hotel (the card is not shown). */
  devices: KioskDeviceView[] | null;
  /** Null: the reader gives no PINs in this hotel. */
  pins: PinList | null;
}) {
  const t = useTranslations('timesettings');
  const tKiosk = useTranslations('kiosk');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const [editing, setEditing] = useState<KioskDeviceView | null>(null);
  const [form, setForm] = useState<Form>({ name: '', idleReturnSeconds: 20, displayLocale: 'de' });
  const [nameError, setNameError] = useState<string | undefined>();
  const [revoking, setRevoking] = useState<KioskDeviceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const languageOf = (code: string) => {
    const language = DEVICE_LANGUAGES.find((l) => l.code === code);
    return language ? tKiosk(language.label) : code;
  };
  const deviceMeta = (device: KioskDeviceView) =>
    [
      t('registered-on', { date: formatDate(new Date(device.registeredAt)) }),
      device.revokedAt
        ? t('revoked-on', { date: formatDate(new Date(device.revokedAt)) })
        : device.lastSeenAt
          ? t('last-active', { when: formatDateTime(new Date(device.lastSeenAt)) })
          : t('not-used-yet'),
      languageOf(device.displayLocale),
      t('idle-seconds', { seconds: device.idleReturnSeconds }),
    ].join(' · ');

  function edit(device: KioskDeviceView) {
    setForm({ name: device.name, idleReturnSeconds: device.idleReturnSeconds, displayLocale: device.displayLocale });
    setNameError(undefined);
    setProblem(null);
    setEditing(device);
  }

  function failed(error: unknown) {
    if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') return t('changed-meanwhile');
    if (error instanceof ApiError && error.code === 'INVALID_STATE') return t('device-not-active');
    return t('device-change-failed');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const name = form.name.trim();
    if (name.length === 0 || name.length > 60) return setNameError(tKiosk('name-length'));
    setBusy(true);
    setProblem(null);
    try {
      await api(`/admin/kiosk-devices/${editing.id}`, { method: 'PUT', body: { ...form, name, version: editing.version } });
      setEditing(null);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.details[0]?.field === 'name')
        setNameError(tKiosk('name-length'));
      else setProblem(failed(error));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!revoking || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await api(`/admin/kiosk-devices/${revoking.id}/revoke`, { body: { version: revoking.version } });
      setRevoking(null);
      router.refresh();
    } catch (error) {
      setProblem(failed(error));
    } finally {
      setBusy(false);
    }
  }

  // Active phones first, then the replaced and revoked ones as history; each group newest first (the server's order).
  const ordered = devices ? [...devices.filter((d) => d.status === 'ACTIVE'), ...devices.filter((d) => d.status !== 'ACTIVE')] : [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('time-settings')} subtitle={hotel ? hotel.name : t('choose-hotel')} />
      {tabs}
      {hotel && devices ? (
        <Panel title={t('reception-devices')}>
          <p className="text-xs text-fg-muted">{t('clocking-with-a-pin-only')}</p>
          {ordered.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {ordered.map((device) => (
                <ListRow
                  key={device.id}
                  data-device={device.id}
                  icon={<User />}
                  title={device.name}
                  meta={deviceMeta(device)}
                  muted={device.status !== 'ACTIVE'}
                  badge={
                    device.status === 'ACTIVE' ? null : (
                      <Badge tone="neutral">{device.status === 'REPLACED' ? t('status-replaced') : t('status-revoked')}</Badge>
                    )
                  }
                  action={
                    device.status === 'ACTIVE' ? (
                      <>
                        <Button variant="ghost" size="small" onClick={() => edit(device)}>
                          {tCommon('change')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="small"
                          onClick={() => {
                            setProblem(null);
                            setRevoking(device);
                          }}
                        >
                          {t('revoke')}
                        </Button>
                      </>
                    ) : undefined
                  }
                />
              ))}
            </ul>
          ) : (
            <ListEmpty title={t('no-devices')} text={t('no-devices-text')} />
          )}
          <div>
            <Link href="/kiosk/setup" className={buttonVariants({ variant: 'outline' })}>
              {t('register-this-device')}
            </Link>
          </div>
        </Panel>
      ) : null}
      {hotel && pins ? (
        <Panel title={t('pin-management')}>
          <p className="text-xs text-fg-muted">{t('the-fourdigit-pin-is-assigned')}</p>
          {pins.people.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {pins.people.map((person) => {
                const name = `${person.firstName} ${person.lastName}`;
                return (
                  <ListRow
                    key={person.employeeId}
                    data-pin-person={person.employeeId}
                    icon={<User />}
                    title={name}
                    meta={
                      person.active && person.assignedAt
                        ? t('pin-set-on', { date: formatDate(new Date(person.assignedAt)) })
                        : t('no-pin-yet')
                    }
                    action={
                      pins.may.assign ? (
                        <AssignPin employeeId={person.employeeId} name={name} active={person.active} onDone={() => router.refresh()} />
                      ) : undefined
                    }
                  />
                );
              })}
            </ul>
          ) : (
            <ListEmpty title={t('no-people')} />
          )}
        </Panel>
      ) : null}

      <Sheet
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={t('change-device')}
        subtitle={editing?.name}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void save(event)}
        footer={<SheetFooter onClose={() => setEditing(null)} busy={busy} label={tCommon('save')} />}
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <Field label={tKiosk('device-name')} htmlFor="device-name" error={nameError} hint={tKiosk('name-hint')}>
          <Input
            id="device-name"
            value={form.name}
            maxLength={60}
            invalid={Boolean(nameError)}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        <Field label={tKiosk('return-to-pin-entry-after')} htmlFor="device-idle">
          <select
            id="device-idle"
            className={selectClass}
            value={form.idleReturnSeconds}
            onChange={(event) => setForm({ ...form, idleReturnSeconds: Number(event.target.value) })}
          >
            {idleChoicesWith(editing?.idleReturnSeconds ?? form.idleReturnSeconds).map((seconds) => (
              <option key={seconds} value={seconds}>
                {tKiosk('seconds', { count: seconds })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tKiosk('device-language')} htmlFor="device-language">
          <select
            id="device-language"
            className={selectClass}
            value={form.displayLocale}
            onChange={(event) => setForm({ ...form, displayLocale: event.target.value })}
          >
            {DEVICE_LANGUAGES.map((language) => (
              <option key={language.code} value={language.code}>
                {tKiosk(language.label)}
              </option>
            ))}
          </select>
        </Field>
      </Sheet>

      <Dialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={t('revoke-title')}
        closeLabel={tCommon('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setRevoking(null)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void revoke()}>
              {t('revoke')}
            </Button>
          </>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <p className="text-sm">{t('revoke-text', { name: revoking?.name ?? '' })}</p>
      </Dialog>
    </div>
  );
}
