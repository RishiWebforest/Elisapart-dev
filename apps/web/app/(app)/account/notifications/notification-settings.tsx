'use client';
// COM-08 (frames 66:9189 desktop, 66:9590 phone, 66:9876 push not allowed, 66:10205 mandatory locked).
// Every change is saved at once. Push on this device is the browser's permission plus a subscription
// of this device (PS-1).
import type { NotificationSettingsView } from '@elisapart/core';
import { BellRing, CheckSquare, Database, Lock, Moon, ShieldAlert, UserRound, UsersRound, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Switch } from '@/components/admin/switch';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push';
import { cn } from '@/lib/cn';

const GROUP_ICONS: Record<string, LucideIcon> = {
  tasks: CheckSquare,
  account: UserRound,
  security: ShieldAlert,
  masterdata: Database,
  employees: UsersRound,
};
const never = () => () => undefined;

export function NotificationSettingsPage({ initial }: { initial: NotificationSettingsView }) {
  const t = useTranslations('notifications');
  const [settings, setSettings] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(0);
  const [later, setLater] = useState(false);
  // What the browser allows, read in the browser; `asked` reads it again after the dialog.
  const browser = useSyncExternalStore(
    never,
    () => `${pushState(settings.vapidPublicKey)}:${asked}`,
    () => 'loading',
  ).split(':')[0] as PushState | 'loading';

  // Shown at once, saved behind it; on an error the screen goes back to what is saved.
  const change = async (body: { pushMode?: 'IMMEDIATE' | 'BUNDLED'; groups?: Record<string, boolean> }) => {
    setProblem(null);
    const before = settings;
    setSettings((current) => ({
      ...current,
      pushMode: body.pushMode ?? current.pushMode,
      groups: current.groups.map((group) =>
        body.groups && group.key in body.groups ? { ...group, push: body.groups[group.key] ?? group.push } : group,
      ),
    }));
    setBusy(true);
    try {
      setSettings(await api<NotificationSettingsView>('/account/notification-settings', { method: 'PATCH', body }));
    } catch (error) {
      setSettings(before);
      setProblem(error instanceof ApiError && error.code === 'INVALID_STATE' ? t('mandatory-locked') : t('save-failed'));
    } finally {
      setBusy(false);
    }
  };

  const allow = async () => {
    if (!settings.vapidPublicKey) return;
    setProblem(null);
    setBusy(true);
    try {
      const id = await enablePush(settings.vapidPublicKey);
      setSettings((current) => ({ ...current, device: { subscriptionId: id } }));
    } catch (error) {
      // PS-3: the account has its limit of devices with push; the server names the limit.
      const limit = error instanceof ApiError && error.code === 'PUSH_DEVICE_LIMIT' ? Number(error.details[0]?.code) : null;
      setProblem(limit ? t('push-device-limit', { count: limit }) : t('push-failed'));
    } finally {
      setAsked((n) => n + 1);
      setBusy(false);
    }
  };

  const switchOff = async () => {
    if (!settings.device.subscriptionId) return;
    setProblem(null);
    setBusy(true);
    try {
      await disablePush(settings.device.subscriptionId);
      setSettings((current) => ({ ...current, device: { subscriptionId: null } }));
      setLater(true);
    } catch {
      setProblem(t('save-failed'));
    } finally {
      setBusy(false);
    }
  };

  const on = browser === 'granted' && settings.device.subscriptionId !== null;
  const hours = settings.bundle.intervalMinutes / 60;
  const every = Number.isInteger(hours)
    ? t('every-hours', { count: hours })
    : t('every-minutes', { count: settings.bundle.intervalMinutes });
  const quiet = settings.quietPeriod.start === settings.quietPeriod.end;

  return (
    <div className="mx-auto flex max-w-[48rem] flex-col gap-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {problem ? <Alert tone="danger" title={problem} /> : null}

      {/* Push on this device. */}
      <div data-push-state={on ? 'on' : browser}>
        {browser === 'loading' ? null : on ? (
          <Alert tone="success" title={t('push-on')}>
            <div className="mt-2">
              <Button variant="outline" disabled={busy} onClick={() => void switchOff()}>
                {t('push-switch-off')}
              </Button>
            </div>
          </Alert>
        ) : browser === 'denied' ? (
          <Alert tone="warning" title={t('push-denied')}>
            {t('push-denied-text')}
          </Alert>
        ) : browser === 'apple-browser' ? (
          <Alert tone="info" title={t('push-apple')}>
            {t('push-apple-text')}
          </Alert>
        ) : browser === 'unsupported' ? (
          <Alert tone="neutral" title={t('push-unsupported')}>
            {t('push-only-board')}
          </Alert>
        ) : browser === 'no-key' ? (
          <Alert tone="neutral" title={t('push-not-set-up')}>
            {t('push-only-board')}
          </Alert>
        ) : later ? null : (
          <section className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4">
            <BellRing aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-brand" />
            <div className="flex flex-1 flex-col gap-1">
              <h2 className="font-medium">{t('push-ask')}</h2>
              <p className="text-sm text-fg-muted">{t('push-ask-text')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => void allow()}>
                  {t('allow')}
                </Button>
                <Button variant="outline" onClick={() => setLater(true)}>
                  {t('later')}
                </Button>
              </div>
            </div>
          </section>
        )}
      </div>

      <Panel title={t('delivery')}>
        <div role="radiogroup" aria-label={t('delivery')} className="flex flex-col gap-2">
          {(['IMMEDIATE', 'BUNDLED'] as const).map((mode) => (
            <label
              key={mode}
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-md border px-4 py-3',
                settings.pushMode === mode ? 'border-primary bg-primary-subtle' : 'border-border',
              )}
            >
              <input
                type="radio"
                name="push-mode"
                value={mode}
                checked={settings.pushMode === mode}
                disabled={busy}
                onChange={() => void change({ pushMode: mode })}
                className="mt-1 accent-[var(--action-primary)]"
              />
              <span className="flex flex-col">
                <span className="text-sm font-medium">{mode === 'IMMEDIATE' ? t('immediately') : t('bundled', { every })}</span>
                <span className="text-xs text-fg-muted">{mode === 'IMMEDIATE' ? t('immediately-text') : t('bundled-text')}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="text-xs text-fg-muted">{t('delivery-note')}</p>
      </Panel>

      <div className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4">
        <Moon aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-muted" />
        <p className="text-sm">
          {quiet ? t('no-quiet') : t('quiet', { start: settings.quietPeriod.start, end: settings.quietPeriod.end })}
        </p>
      </div>

      <Panel title={t('events')}>
        <ul className="flex flex-col divide-y divide-border">
          {settings.groups.map((group) => {
            const Icon = GROUP_ICONS[group.key] ?? BellRing;
            return (
              <li key={group.key} data-group={group.key} className="flex items-center gap-3 py-3">
                <Icon aria-hidden className="size-5 shrink-0 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{t(`group-${group.key}`)}</p>
                  <p className="text-xs text-fg-muted">
                    {group.mandatory ? t('always') : group.push ? t('push-and-board') : t('board-only')}
                  </p>
                </div>
                {group.mandatory ? (
                  <span className="flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs font-medium text-fg-muted">
                    <Lock aria-hidden className="size-3" />
                    {t('mandatory')}
                  </span>
                ) : (
                  <Switch
                    checked={group.push}
                    disabled={busy}
                    label={t('push-for', { group: t(`group-${group.key}`) })}
                    onChange={(next) => void change({ groups: { [group.key]: next } })}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
