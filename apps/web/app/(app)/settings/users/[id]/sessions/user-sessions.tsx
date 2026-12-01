'use client';
// SA-07 (frames 310:15576 desktop, 310:16050 mobile, 310:16482 terminated, 310:17111 suspicious event,
// 337:38363 confirm end all sessions). Another person's sessions and security events; IP addresses
// only for holders of the session right (otherwise hidden and said so).
import { CircleAlert, CircleCheck, Clock, KeyRound, LogIn, MonitorSmartphone, ShieldAlert, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { More, useMore } from '@/components/admin/more';
import { api, apiPage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type { Messages } from 'next-intl';

interface SecurityEvent {
  id: string;
  occurredAt: string;
  type: string;
  suspicious: boolean;
  ip?: string | null;
  detail: Record<string, unknown>;
}

interface View {
  user: { id: string; displayName: string };
  mayViewUsers?: boolean;
  sessions: {
    id: string;
    device: string;
    browser?: string;
    platform?: string;
    authMethod: string;
    startedAt: string;
    lastActivityAt: string;
    locked: boolean;
    ip?: string | null;
  }[];
  events: SecurityEvent[];
  eventsNextCursor: string | null;
  hiddenFields: { field: string }[];
}

const eventIcon: Record<string, ReactNode> = {
  LOGIN_SUCCEEDED: <LogIn />,
  LOGIN_FAILED: <CircleAlert />,
  ACCOUNT_TEMP_LOCKED: <ShieldAlert />,
  SESSION_LOCKED: <Clock />,
  SESSION_UNLOCKED: <CircleCheck />,
  PASSKEY_REGISTERED: <KeyRound />,
  PASSKEY_REMOVED: <KeyRound />,
  NEW_DEVICE: <MonitorSmartphone />,
};

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Row({ icon, title, meta, action, tone }: { icon: ReactNode; title: string; meta: string; action?: ReactNode; tone?: 'warning' }) {
  return (
    <li
      className={`flex items-center gap-3 rounded-md border px-4 py-3 ${tone === 'warning' ? 'border-status-warning-fg/40 bg-status-warning-bg' : 'border-border'}`}
    >
      <span aria-hidden className="text-fg-muted [&_svg]:size-5">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{title}</p>
        <p className="text-xs text-fg-muted">{meta}</p>
      </div>
      {action}
    </li>
  );
}

export function UserSessions({ view, own = false }: { view: View; own?: boolean }) {
  const t = useTranslations('system');
  const tEvents = useTranslations('securityevents');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const tAuth = useTranslations('auth');
  const tUnits = useTranslations('units');
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // U-10: the newest 50 events come with the page; "more" adds older ones of this account.
  const events = useMore(view.events, view.eventsNextCursor, (cursor) =>
    apiPage<SecurityEvent[]>(`/admin/security-events?userId=${view.user.id}&cursor=${encodeURIComponent(cursor)}`),
  );
  const suspicious = events.rows.filter((event) => event.suspicious);
  const lastSuspicious = suspicious[0];
  const ipHidden = view.hiddenFields.some((field) => field.field === 'ip');
  const method = (value: string) =>
    t(value === 'PASSKEY' ? 'method-passkey' : value === 'PASSWORD' ? 'method-password' : 'method-recovery-link');
  const eventLabel = (event: SecurityEvent) => {
    // S-7: a session that ended because someone signed in in the same browser says so.
    if (event.type === 'SESSION_ENDED' && event.detail?.reason === 'REPLACED_BY_SIGN_IN') return tEvents('session-ended-replaced');
    // Checked with has(): an event type without a text shows its code.
    const key = event.type.toLowerCase().replaceAll('_', '-') as keyof Messages['securityevents'];
    return tEvents.has(key) ? tEvents(key) : event.type;
  };

  async function endSession(id: string) {
    setBusy(true);
    setProblem(null);
    // A refusal is said (review 01, F-25); the list is loaded again either way.
    await api(`/admin/sessions/${id}/end`, { body: {} }).catch(() => setProblem(tUnits('error')));
    setBusy(false);
    router.refresh();
  }

  async function endAll() {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const { ended } = await api<{ ended: number }>(`/admin/users/${view.user.id}/sessions/end-all`, { body: {} });
      setNotice(t('sessions-ended', { count: ended }));
    } catch {
      setProblem(tUnits('error'));
    } finally {
      setBusy(false);
      setConfirming(false);
      router.refresh();
    }
  }

  return (
    <div className="flex max-w-[58rem] flex-col gap-6">
      <div className="flex flex-col gap-1">
        <nav aria-label="Breadcrumb" className="text-sm text-fg-muted">
          {view.mayViewUsers ? (
            <>
              <Link href="/settings/users" className="hover:text-fg hover:underline">
                {tNav('users')}
              </Link>{' '}
              <span aria-hidden>›</span>{' '}
              <Link href={`/settings/users/${view.user.id}/rights`} className="hover:text-fg hover:underline">
                {view.user.displayName}
              </Link>
            </>
          ) : (
            <>
              <span>{tNav('users')}</span> <span aria-hidden>›</span> <span>{view.user.displayName}</span>
            </>
          )}{' '}
          <span aria-hidden>›</span> <span className="text-fg">{t('sessions')}</span>
        </nav>
        <h1 className="text-2xl font-semibold">{t('sessions-devices')}</h1>
        <p className="text-sm text-fg-muted">{view.user.displayName}</p>
      </div>

      {lastSuspicious ? (
        <Alert tone="warning" title={t('unusual-signin-attempts')}>
          {t('unusual-signin-attempts-text', {
            count: suspicious.length,
            time: formatDateTime(new Date(lastSuspicious.occurredAt)),
          })}
        </Alert>
      ) : null}
      {notice ? <Alert tone="success" title={notice} /> : null}
      {problem ? <Alert tone="danger" title={problem} /> : null}

      {view.sessions.length ? (
        <Button variant="destructive" onClick={() => setConfirming(true)} disabled={busy} className="self-start">
          {t('end-all-sessions')}
        </Button>
      ) : null}

      <Card title={t('active-sessions')}>
        {view.sessions.length ? (
          <ul className="flex flex-col gap-2">
            {view.sessions.map((session) => (
              <Row
                key={session.id}
                icon={<UserRound />}
                title={
                  session.browser && session.platform
                    ? tAuth('device-label', { browser: session.browser, platform: session.platform })
                    : session.device
                }
                meta={[
                  method(session.authMethod),
                  session.ip,
                  session.locked
                    ? t('locked-since-time', { time: formatDateTime(new Date(session.lastActivityAt)) })
                    : t('active-since', { time: formatDateTime(new Date(session.startedAt)) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                action={
                  <Button variant="ghost" size="small" onClick={() => endSession(session.id)} disabled={busy}>
                    {t('end-session')}
                  </Button>
                }
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-fg-muted">{t('no-active-sessions')}</p>
        )}
      </Card>

      <Card title={t('security-events')}>
        {events.rows.length ? (
          <ul className="flex flex-col gap-2">
            {events.rows.map((event) => (
              <Row
                key={event.id}
                tone={event.suspicious ? 'warning' : undefined}
                icon={eventIcon[event.type] ?? <ShieldAlert />}
                title={eventLabel(event)}
                meta={[formatDateTime(new Date(event.occurredAt)), event.ip].filter(Boolean).join(' · ')}
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-fg-muted">{t('no-security-events')}</p>
        )}
        <More more={events.more} />
      </Card>

      <p className="text-xs text-fg-muted">
        {t('nobody-sees-passwords-signins-and')} {ipHidden ? t('hidden-ip') : null}
      </p>

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t('end-all-sessions-2')}
        closeLabel={tCommon('cancel')}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" onClick={endAll} disabled={busy}>
              {t('end-all-sessions')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-muted">
          {own ? t('end-all-sessions-own') : t('end-all-sessions-text', { name: view.user.displayName })}
        </p>
      </Dialog>
    </div>
  );
}
