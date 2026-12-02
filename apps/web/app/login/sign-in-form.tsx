'use client';
// COM-01 Sign in (design: frames 63:850 desktop, 63:1077 mobile and its states). Passkey first,
// e-mail and password as the fallback. Every message comes from the API's error code.
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { LockKeyhole } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError, isPasskeyCancel } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { safeNext } from '@/lib/next-path';

type Problem = { tone: 'danger' | 'warning'; title: string; text?: string; locked?: boolean; fieldError?: boolean };

interface SignedIn {
  next: string;
}

const noSubscription = () => () => undefined;

/** Whether this browser can use passkeys; null while rendering on the server. */
export function usePasskeySupport(): boolean | null {
  return useSyncExternalStore(noSubscription, browserSupportsWebAuthn, () => null);
}

/** `unsaved`: the session ended while a change was being sent; it was not saved (lib/api.ts). */
export function SignInForm({ next, unsaved = false }: { next?: string; unsaved?: boolean }) {
  const t = useTranslations('auth');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(
    unsaved ? { tone: 'danger', title: t('not-saved'), text: t('not-saved-ended') } : null,
  );
  const passkeys = usePasskeySupport();

  function explain(error: unknown): Problem {
    if (!(error instanceof ApiError)) return { tone: 'danger', title: tErrors('something-went-wrong') };
    switch (error.code) {
      case 'INVALID_CREDENTIALS': {
        // Review 05 fixes (the open point of 20 Nov): the numbers come from the server only; without them
        // the text names none.
        const max = error.detail('maxAttempts');
        const lock = error.detail('lockMinutes');
        const left = error.detail('attemptsLeft');
        return {
          tone: 'danger',
          title: t('wrong-email-or-password'),
          ...(max && lock && left
            ? { text: t('please-check-your-input-after', { max: Number(max), minutes: Number(lock), attempt: Number(max) - Number(left) }) }
            : {}),
          fieldError: true,
        };
      }
      case 'LOGIN_TEMPORARILY_LOCKED': {
        const until = new Date(error.detail('lockedUntil') ?? Date.now() + Number(error.detail('retryAfter') ?? 0) * 1000);
        // Review 06, F-20: at the last moment of the block the wait rounds to 0; the text says at least 1 minute.
        const minutes = Math.max(1, Number(error.detail('lockMinutes') ?? Math.ceil(Number(error.detail('retryAfter') ?? 0) / 60)));
        return {
          tone: 'warning',
          title: t('too-many-failed-attempts'),
          text: t('locked-until', { time: formatTime(until), minutes }),
          locked: true,
        };
      }
      case 'ACCOUNT_DEACTIVATED':
        return { tone: 'danger', title: t('account-deactivated'), text: t('account-deactivated-text') };
      case 'SUPPORT_ACCESS_INACTIVE':
        return { tone: 'danger', title: tErrors('no-access'), text: t('support-access-inactive') };
      case 'PASSKEY_VERIFICATION_FAILED':
      case 'CHALLENGE_EXPIRED':
        return { tone: 'danger', title: t('passkey-failed') };
      default:
        return { tone: 'danger', title: tErrors('something-went-wrong'), text: error.message };
    }
  }

  async function finish(result: SignedIn) {
    // The API names the security page for a restricted session; otherwise back to where the person came from.
    router.replace(result.next === '/' ? safeNext(next) : result.next);
    router.refresh();
  }

  async function signInWithPasskey() {
    setBusy(true);
    setProblem(null);
    try {
      const { challengeId, options } = await api<{
        challengeId: string;
        options: Parameters<typeof startAuthentication>[0]['optionsJSON'];
      }>('/auth/passkey/options', { body: {} });
      const response = await startAuthentication({ optionsJSON: options });
      await finish(await api<SignedIn>('/auth/passkey/verify', { body: { challengeId, response } }));
    } catch (error) {
      if (!isPasskeyCancel(error)) setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function signInWithPassword(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await finish(await api<SignedIn>('/auth/password', { body: { email, password } }));
    } catch (error) {
      setProblem(explain(error));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  const locked = problem?.locked === true;
  return (
    <div className="flex flex-col gap-5">
      {problem ? (
        <Alert tone={problem.tone} title={problem.title}>
          {problem.text}
        </Alert>
      ) : null}
      {passkeys === false ? (
        <Alert tone="neutral" title={t('passkeys-not-available-on-this')}>
          {t('sign-in-with-your-password')}
        </Alert>
      ) : (
        <>
          <Button size="large" onClick={signInWithPasskey} disabled={busy || locked || passkeys === null}>
            <LockKeyhole aria-hidden />
            {t('sign-in-with-passkey')}
          </Button>
          <p className="text-center text-xs text-fg-muted">{t('or-with-password')}</p>
        </>
      )}
      <form onSubmit={signInWithPassword} className="flex flex-col gap-4" noValidate>
        <Field label={t('email')} htmlFor="email">
          <Input
            id="email"
            type="email"
            autoComplete="username webauthn"
            inputMode="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={locked}
          />
        </Field>
        <Field label={t('password')} htmlFor="password">
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={locked}
            invalid={problem?.fieldError}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={busy || locked || !email || !password}>
          {t('sign-in')}
        </Button>
      </form>
      <Link href="/login/reset" className="self-center text-sm text-fg-brand underline-offset-4 hover:underline">
        {t('forgot-password')}
      </Link>
    </div>
  );
}
