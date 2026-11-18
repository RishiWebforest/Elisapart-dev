'use client';
// COM-04 (frames 64:1987 desktop, 64:2429 mobile, dialogs 164:26357 and 164:26476, states 64:2659
// no passkey yet, 64:2875 device unsupported, 64:3115 last passkey). Critical changes (add or remove
// a passkey, set a first password) need a check from the last minutes: the API answers
// STEP_UP_REQUIRED, the confirm dialog asks for the passkey or password, then the action repeats.
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { KeyRound, LockKeyhole, Plus, TriangleAlert, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError, isPasskeyCancel } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

interface Security {
  passkeys: { id: string; name: string; createdAt: string; lastUsedAt: string | null; synced: boolean }[];
  password: { set: boolean; changedAt: string | null };
  passkeyRequired: boolean;
  sessions: {
    id: string;
    current: boolean;
    locked: boolean;
    device: string;
    browser: string;
    platform: string;
    authMethod: string;
    startedAt: string;
    lastActivityAt: string;
    ip: string | null;
  }[];
}

type RegistrationOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];
const noSubscription = () => () => undefined;

function Row({ icon, title, meta, action }: { icon: ReactNode; title: string; meta?: string; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-md border border-border bg-surface px-4 py-3">
      <span aria-hidden className="text-fg-muted [&_svg]:size-5">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{title}</p>
        {meta ? <p className="text-xs text-fg-muted">{meta}</p> : null}
      </div>
      {action}
    </li>
  );
}

function Section({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {text ? <p className="text-sm text-fg-muted">{text}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function SecurityPage({ security, minLength, restricted }: { security: Security; minLength: number; restricted: boolean }) {
  const t = useTranslations('auth');
  const tCommon = useTranslations('common');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const deviceCanPasskey = useSyncExternalStore(noSubscription, browserSupportsWebAuthn, () => true);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState<null | (() => Promise<void>)>(null);
  const [stepUpPassword, setStepUpPassword] = useState('');
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ challengeId: string; response: unknown } | null>(null);
  const [passkeyName, setPasskeyName] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [form, setForm] = useState({ current: '', next: '', repeat: '', endOthers: true });
  const [formErrors, setFormErrors] = useState<{ current?: string; next?: string; repeat?: string }>({});
  const [notice, setNotice] = useState<string | null>(null);

  /** Runs an action; if it needs a fresh check, asks for one and runs it again afterwards. */
  async function guarded(action: () => Promise<void>) {
    setProblem(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'STEP_UP_REQUIRED') setStepUp(() => action);
      else if (!isPasskeyCancel(error))
        setProblem(
          error instanceof ApiError && error.code === 'LAST_PASSKEY_REQUIRED'
            ? t('passkey-required-text')
            : tErrors('something-went-wrong'),
        );
    } finally {
      setBusy(false);
    }
  }

  async function finishStepUp(method: 'passkey' | 'password', event?: FormEvent) {
    event?.preventDefault();
    const retry = stepUp;
    setStepUpError(null);
    try {
      if (method === 'passkey') {
        const { challengeId, options } = await api<{
          challengeId: string;
          options: Parameters<typeof startAuthentication>[0]['optionsJSON'];
        }>('/auth/step-up/passkey/options', { body: {} });
        await api('/auth/step-up/passkey/verify', { body: { challengeId, response: await startAuthentication({ optionsJSON: options }) } });
      } else {
        await api('/auth/step-up/password', { body: { password: stepUpPassword } });
      }
      setStepUp(null);
      setStepUpPassword('');
      if (retry) await guarded(retry);
    } catch (error) {
      if (isPasskeyCancel(error)) return;
      if (error instanceof ApiError && error.code === 'UNLOCK_ATTEMPTS_EXHAUSTED') router.replace('/login');
      else {
        const left = error instanceof ApiError ? Number(error.detail('attemptsLeft') ?? 0) : 0;
        setStepUpError(left ? `${t('wrong-password')} · ${t('2-attempts-left-then-a', { count: left })}` : t('wrong-password'));
      }
    }
  }

  const addPasskey = () =>
    guarded(async () => {
      const { challengeId, options } = await api<{ challengeId: string; options: RegistrationOptions }>('/account/passkeys/options', {
        body: {},
      });
      const response = await startRegistration({ optionsJSON: options });
      setPasskeyName('');
      setNaming({ challengeId, response });
    });

  async function savePasskey(event: FormEvent) {
    event.preventDefault();
    if (!naming) return;
    const { challengeId, response } = naming;
    setNaming(null);
    await guarded(async () => {
      await api('/account/passkeys', { body: { challengeId, response, name: passkeyName.trim() } });
      router.refresh();
    });
  }

  const removePasskey = (id: string) =>
    guarded(async () => {
      await api(`/account/passkeys/${id}`, { method: 'DELETE' });
      setConfirmRemove(null);
      router.refresh();
    });

  const endSession = (id: string) =>
    guarded(async () => {
      await api(`/account/sessions/${id}`, { method: 'DELETE' });
      router.refresh();
    });

  const endOthers = () =>
    guarded(async () => {
      await api('/account/sessions/end-others', { body: {} });
      router.refresh();
    });

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    const local = {
      ...(form.next.length < minLength ? { next: t('password-too-short', { minLength }) } : {}),
      ...(form.next !== form.repeat ? { repeat: t('passwords-do-not-match') } : {}),
    };
    setFormErrors(local);
    if (Object.keys(local).length) return;
    await guarded(async () => {
      try {
        await api('/account/password', {
          body: {
            ...(security.password.set ? { currentPassword: form.current } : {}),
            password: form.next,
            passwordRepeat: form.repeat,
            endOtherSessions: form.endOthers,
          },
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'CURRENT_PASSWORD_WRONG') {
          setFormErrors({ current: t('wrong-password') });
          return;
        }
        throw error;
      }
      setChanging(false);
      setForm({ current: '', next: '', repeat: '', endOthers: true });
      setNotice(t('password-saved'));
      router.refresh();
    });
  }

  const otherSessions = security.sessions.filter((s) => !s.current);
  const lastPasskey = security.passkeys.length === 1;

  return (
    <div className="flex max-w-[36.25rem] flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold">{t('security')}</h1>
        <p className="text-sm text-fg-muted">{t('passkeys-password-sessions-and-devices')}</p>
      </div>
      {restricted ? <Alert tone="warning" title={t('passkey-required-text')} /> : null}
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}

      <Section title={t('passkeys')} text={t('sign-in-with-face-id')}>
        {!deviceCanPasskey ? (
          <Alert tone="neutral" title={t('this-device-does-not-support')}>
            {t('set-up-passkeys-on-another')}
          </Alert>
        ) : null}
        {security.passkeys.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-md border border-border bg-surface px-6 py-8 text-center">
            <LockKeyhole aria-hidden className="size-8 text-fg-muted" />
            <p className="text-sm font-medium">{t('no-passkey-set-up-yet')}</p>
            <p className="text-sm text-fg-muted">{t('with-a-passkey-you-sign')}</p>
            {deviceCanPasskey ? (
              <Button variant="outline" size="small" onClick={addPasskey} disabled={busy}>
                {tCommon('set-up-passkey')}
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {security.passkeys.map((passkey) => (
                <Row
                  key={passkey.id}
                  icon={<LockKeyhole />}
                  title={passkey.name}
                  meta={
                    passkey.lastUsedAt
                      ? t('passkey-meta', {
                          created: formatDate(new Date(passkey.createdAt)),
                          used: formatDateTime(new Date(passkey.lastUsedAt)),
                        })
                      : t('passkey-meta-unused', { created: formatDate(new Date(passkey.createdAt)) })
                  }
                  action={
                    <Button
                      variant="ghost"
                      size="small"
                      onClick={() => (lastPasskey ? setConfirmRemove(passkey.id) : removePasskey(passkey.id))}
                      disabled={busy}
                    >
                      {tCommon('remove')}
                    </Button>
                  }
                />
              ))}
            </ul>
            {deviceCanPasskey ? (
              <Button variant="outline" onClick={addPasskey} disabled={busy} className="self-start">
                <Plus aria-hidden />
                {t('add-passkey')}
              </Button>
            ) : null}
          </>
        )}
      </Section>

      <Section title={t('password')}>
        <ul>
          <Row
            icon={<KeyRound />}
            title={security.password.set ? t('password') : t('no-password-set')}
            meta={
              security.password.changedAt
                ? t('password-meta', { date: formatDate(new Date(security.password.changedAt)), minLength })
                : t('password-too-short', { minLength })
            }
            action={
              <Button variant="ghost" size="small" onClick={() => setChanging(true)} disabled={busy}>
                {security.password.set ? tCommon('change') : t('set-password')}
              </Button>
            }
          />
        </ul>
      </Section>

      <Section title={t('active-sessions-devices')} text={t('every-signin-is-logged-end')}>
        <ul className="flex flex-col gap-2">
          {security.sessions.map((session) => (
            <Row
              key={session.id}
              icon={<UserRound />}
              title={
                session.browser && session.platform
                  ? t('device-label', { browser: session.browser, platform: session.platform })
                  : session.device
              }
              meta={
                session.current
                  ? t('potsdam-now-this-session', { when: formatDateTime(new Date(session.lastActivityAt)) })
                  : t('last-active', { time: formatDateTime(new Date(session.lastActivityAt)) })
              }
              action={
                session.current ? null : (
                  <Button variant="ghost" size="small" onClick={() => endSession(session.id)} disabled={busy}>
                    {tCommon('sign-out')}
                  </Button>
                )
              }
            />
          ))}
        </ul>
        {otherSessions.length ? (
          <Button variant="destructive" onClick={endOthers} disabled={busy} className="self-start">
            {t('end-all-other-sessions')}
          </Button>
        ) : null}
      </Section>

      <Dialog
        open={changing}
        onClose={() => setChanging(false)}
        title={security.password.set ? t('change-password') : t('set-password')}
        closeLabel={tCommon('cancel')}
        footer={
          <>
            <Button variant="outline" onClick={() => setChanging(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" form="password-form" disabled={busy}>
              {security.password.set ? t('change-password') : t('set-password')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-muted">{t('at-least-12-characters-passkeys', { minLength })}</p>
        <form id="password-form" onSubmit={changePassword} className="flex flex-col gap-4" noValidate>
          {security.password.set ? (
            <Field label={t('current-password')} htmlFor="current" error={formErrors.current}>
              <Input
                id="current"
                type="password"
                autoComplete="current-password"
                value={form.current}
                onChange={(e) => setForm({ ...form, current: e.target.value })}
                invalid={!!formErrors.current}
              />
            </Field>
          ) : null}
          <Field label={t('new-password')} htmlFor="next" error={formErrors.next}>
            <Input
              id="next"
              type="password"
              autoComplete="new-password"
              value={form.next}
              onChange={(e) => setForm({ ...form, next: e.target.value })}
              invalid={!!formErrors.next}
            />
          </Field>
          <Field label={t('repeat-new-password')} htmlFor="repeat" error={formErrors.repeat}>
            <Input
              id="repeat"
              type="password"
              autoComplete="new-password"
              value={form.repeat}
              onChange={(e) => setForm({ ...form, repeat: e.target.value })}
              invalid={!!formErrors.repeat}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.endOthers}
              onChange={(e) => setForm({ ...form, endOthers: e.target.checked })}
              className="size-4 accent-[var(--action-primary)]"
            />
            {t('end-all-other-sessions')}
          </label>
          <p className="text-xs text-fg-muted">{t('afterwards-you-are-signed-out')}</p>
        </form>
      </Dialog>

      <Dialog
        open={naming !== null}
        onClose={() => setNaming(null)}
        title={t('name-the-passkey')}
        closeLabel={tCommon('cancel')}
        footer={
          <>
            <Button variant="outline" onClick={() => setNaming(null)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" form="passkey-name-form" disabled={!passkeyName.trim()}>
              {t('save-passkey')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-muted">{t('face-id-or-touch-id')}</p>
        <form id="passkey-name-form" onSubmit={savePasskey} className="flex flex-col gap-2">
          <Field label={t('passkey-name')} htmlFor="passkey-name" hint={t('the-name-helps-you-tell')}>
            <Input id="passkey-name" value={passkeyName} onChange={(e) => setPasskeyName(e.target.value)} maxLength={60} autoFocus />
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        title={t('remove-your-last-passkey')}
        closeLabel={tCommon('cancel')}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmRemove(null)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => confirmRemove && removePasskey(confirmRemove)} disabled={busy}>
              {tCommon('remove-passkey')}
            </Button>
          </>
        }
      >
        <div className="flex gap-3 text-sm text-fg-muted">
          <TriangleAlert aria-hidden className="size-5 shrink-0 text-status-danger-fg" />
          <p>{t('afterwards-only-password-signin-is')}</p>
        </div>
      </Dialog>

      <Dialog open={stepUp !== null} onClose={() => setStepUp(null)} title={t('confirm-identity')} closeLabel={tCommon('cancel')}>
        <p className="text-sm text-fg-muted">{t('confirm-identity-text')}</p>
        {stepUpError ? <Alert tone="danger" title={stepUpError} /> : null}
        {security.passkeys.length && deviceCanPasskey ? (
          <>
            <Button onClick={() => finishStepUp('passkey')}>
              <LockKeyhole aria-hidden />
              {t('confirm-with-passkey')}
            </Button>
            <p className="text-center text-xs text-fg-muted">{t('or-with-password')}</p>
          </>
        ) : null}
        {security.password.set ? (
          <form onSubmit={(event) => finishStepUp('password', event)} className="flex flex-col gap-3">
            <Field label={t('password')} htmlFor="step-up-password">
              <Input
                id="step-up-password"
                type="password"
                autoComplete="current-password"
                value={stepUpPassword}
                onChange={(e) => setStepUpPassword(e.target.value)}
              />
            </Field>
            <Button type="submit" variant="secondary" disabled={!stepUpPassword}>
              {tCommon('confirm')}
            </Button>
          </form>
        ) : null}
      </Dialog>
    </div>
  );
}
