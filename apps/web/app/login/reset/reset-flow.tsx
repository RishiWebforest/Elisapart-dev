'use client';
// COM-02 (frames 63:2157, 164:26261, 63:2330, 63:2511, 63:2692). One page for "forgot password" and
// for e-mailed links. The link's secret is in the URL fragment (#token=…), which the browser never
// sends to a server; it is read here, checked, and removed from the address bar.
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { KeyRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError, isPasskeyCancel } from '@/lib/api';
import { formatCountdown } from '@/lib/format';
import type { SignInSettings } from '@elisapart/core';

type Checked = { purpose: 'PASSWORD_RESET' | 'INVITATION'; email: string; passkeyRequired: boolean; token: string } | { expired: true };
type SignedIn = { next: string };

const subscribeHash = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};
const tokenFrom = (hash: string) => /(?:^#|&)token=([A-Za-z0-9_-]{20,100})/.exec(hash)?.[1] ?? null;

function Heading({ title, text }: { title: string; text?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-xl font-semibold">{title}</h1>
      {text ? <p className="text-sm text-fg-muted">{text}</p> : null}
    </div>
  );
}

function BackToSignIn() {
  const t = useTranslations('auth');
  return (
    <Link href="/login" className="self-center text-sm text-fg-brand underline-offset-4 hover:underline">
      {t('back-to-signin')}
    </Link>
  );
}

export function ResetFlow({ settings }: { settings: SignInSettings }) {
  const t = useTranslations('auth');
  const tCommon = useTranslations('common');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const hashToken = tokenFrom(
    useSyncExternalStore(
      subscribeHash,
      () => window.location.hash,
      () => '',
    ),
  );
  const [checked, setChecked] = useState<Checked | null>(null);
  const [saved, setSaved] = useState<SignedIn | null>(null);
  // A support account's password or passkey is saved, but it signs in only while an access runs (P-10).
  const [waiting, setWaiting] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; repeat?: string }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Check the link once, then take the secret out of the address bar.
  useEffect(() => {
    if (!hashToken) return;
    api<{ purpose: 'PASSWORD_RESET' | 'INVITATION'; email: string; passkeyRequired: boolean }>('/auth/account-tokens/check', {
      body: { token: hashToken },
    })
      .then((result) => setChecked({ ...result, token: hashToken }))
      .catch(() => setChecked({ expired: true }))
      .finally(() => window.history.replaceState(null, '', window.location.pathname));
  }, [hashToken]);

  useEffect(() => {
    if (resendAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resendAt]);

  const secondsLeft = resendAt === null ? 0 : Math.max(0, Math.ceil((resendAt - now) / 1000));

  function passwordErrors(error: ApiError) {
    const next: { password?: string; repeat?: string } = {};
    for (const detail of error.details) {
      if (detail.code === 'too_short') next.password = t('password-too-short', { minLength: settings.passwordMinLength });
      if (detail.code === 'mismatch') next.repeat = t('passwords-do-not-match');
    }
    return next;
  }

  async function requestLink(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api('/auth/password-reset/request', { body: { email } });
      setResendAt(Date.now() + settings.resendCooldownSeconds * 1000);
      setNow(Date.now());
    } catch (error) {
      if (error instanceof ApiError && error.code === 'RESEND_TOO_SOON') {
        setResendAt(Date.now() + Number(error.detail('retryAfter') ?? settings.resendCooldownSeconds) * 1000);
        setNow(Date.now());
      } else setProblem(tErrors('something-went-wrong'));
    } finally {
      setBusy(false);
    }
  }

  async function savePassword(event: FormEvent, token: string, purpose: 'PASSWORD_RESET' | 'INVITATION') {
    event.preventDefault();
    const local = {
      ...(password.length < settings.passwordMinLength
        ? { password: t('password-too-short', { minLength: settings.passwordMinLength }) }
        : {}),
      ...(password !== repeat ? { repeat: t('passwords-do-not-match') } : {}),
    };
    setFieldErrors(local);
    if (Object.keys(local).length) return;
    setBusy(true);
    setProblem(null);
    try {
      const path = purpose === 'PASSWORD_RESET' ? '/auth/password-reset/complete' : '/auth/invitation/complete';
      const result = await api<SignedIn>(path, { body: { token, password, passwordRepeat: repeat } });
      if (purpose === 'PASSWORD_RESET') setSaved(result);
      else router.replace(result.next);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') setFieldErrors(passwordErrors(error));
      else if (error instanceof ApiError && error.code === 'SUPPORT_ACCESS_INACTIVE') setWaiting(true);
      else if (error instanceof ApiError && error.code === 'LINK_INVALID_OR_EXPIRED') setChecked({ expired: true });
      else setProblem(tErrors('something-went-wrong'));
    } finally {
      setBusy(false);
    }
  }

  async function invitationPasskey(token: string) {
    setBusy(true);
    setProblem(null);
    try {
      const { challengeId, options } = await api<{ challengeId: string; options: Parameters<typeof startRegistration>[0]['optionsJSON'] }>(
        '/auth/invitation/passkey/options',
        { body: { token } },
      );
      const response = await startRegistration({ optionsJSON: options });
      const result = await api<SignedIn>('/auth/invitation/passkey/verify', {
        body: { token, challengeId, response, name: t('this-device') },
      });
      router.replace(result.next);
    } catch (error) {
      if (isPasskeyCancel(error)) return;
      if (error instanceof ApiError && error.code === 'SUPPORT_ACCESS_INACTIVE') setWaiting(true);
      else if (error instanceof ApiError && error.code === 'LINK_INVALID_OR_EXPIRED') setChecked({ expired: true });
      else setProblem(t('passkey-failed'));
    } finally {
      setBusy(false);
    }
  }

  const problemAlert = problem ? <Alert tone="danger" title={problem} /> : null;

  if (waiting) {
    return (
      <div className="flex flex-col gap-5">
        <Heading title={t('support-saved')} text={t('support-saved-text')} />
        <Button variant="secondary" onClick={() => router.replace('/login')}>
          {t('sign-in')}
        </Button>
      </div>
    );
  }

  if (saved) {
    return (
      <div className="flex flex-col gap-5">
        <Heading title={t('password-saved')} text={t('you-can-now-sign-in')} />
        <Button variant="secondary" onClick={() => router.replace(saved.next)}>
          {t('sign-in-now')}
        </Button>
      </div>
    );
  }

  if (hashToken && !checked) return <p className="text-center text-sm text-fg-muted">{tCommon('please-wait')}</p>;

  if (checked && 'expired' in checked) {
    return (
      <div className="flex flex-col gap-5">
        <Heading title={t('link-expired')} text={t('link-expired-text')} />
        <Button variant="secondary" onClick={() => setChecked(null)}>
          {t('request-a-new-link')}
        </Button>
        <BackToSignIn />
      </div>
    );
  }

  if (checked) {
    const invitation = checked.purpose === 'INVITATION';
    const passwordForm = (
      <form onSubmit={(event) => savePassword(event, checked.token, checked.purpose)} className="flex flex-col gap-4" noValidate>
        <Field label={t('new-password')} htmlFor="password" error={fieldErrors.password}>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={!!fieldErrors.password}
            aria-describedby={fieldErrors.password ? 'password-error' : undefined}
          />
        </Field>
        <Field label={t('repeat-password')} htmlFor="repeat" error={fieldErrors.repeat}>
          <Input
            id="repeat"
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
            invalid={!!fieldErrors.repeat}
            aria-describedby={fieldErrors.repeat ? 'repeat-error' : undefined}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={busy || !password || !repeat}>
          {t('save-password')}
        </Button>
      </form>
    );
    if (!invitation) {
      return (
        <div className="flex flex-col gap-5">
          <Heading
            title={t('set-a-new-password')}
            text={t('at-least-12-characters-the', { minLength: settings.passwordMinLength, email: checked.email })}
          />
          {problemAlert}
          {passwordForm}
        </div>
      );
    }
    const passkeys = browserSupportsWebAuthn();
    return (
      <div className="flex flex-col gap-5">
        <Heading
          title={t('invitation-title')}
          text={checked.passkeyRequired ? t('invitation-passkey-only') : t('invitation-text', { email: checked.email })}
        />
        {problemAlert}
        {passkeys ? (
          <Button size="large" onClick={() => invitationPasskey(checked.token)} disabled={busy}>
            <KeyRound aria-hidden />
            {tCommon('set-up-passkey')}
          </Button>
        ) : (
          <Alert tone="neutral" title={t('passkeys-not-available-on-this')} />
        )}
        {checked.passkeyRequired && passkeys ? null : (
          <>
            {passkeys ? <p className="text-center text-xs text-fg-muted">{t('or-set-a-password')}</p> : null}
            <p className="text-xs text-fg-muted">{t('password-too-short', { minLength: settings.passwordMinLength })}</p>
            {passwordForm}
          </>
        )}
      </div>
    );
  }

  const sent = resendAt !== null;
  return (
    <div className="flex flex-col gap-5">
      {sent ? (
        <Alert tone="neutral" title={t('link-sent')}>
          {t('if-an-account-belongs-to', { minutes: settings.resetLinkMinutes, seconds: settings.resendCooldownSeconds })}
        </Alert>
      ) : null}
      <Heading title={t('reset-password')} text={t('we-will-send-a-link', { minutes: settings.resetLinkMinutes })} />
      {problemAlert}
      <form onSubmit={requestLink} className="flex flex-col gap-4" noValidate>
        <Field label={t('email')} htmlFor="email">
          <Input
            id="email"
            type="email"
            autoComplete="username"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={busy || !email || secondsLeft > 0}>
          {secondsLeft > 0 ? t('send-again-058', { time: formatCountdown(secondsLeft) }) : t('send-link')}
        </Button>
      </form>
      <BackToSignIn />
    </div>
  );
}
