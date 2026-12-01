'use client';
// COM-03 (frames 63:3173 desktop, 63:3697 mobile, 63:3953 biometrics unavailable, 63:4209 wrong
// credential). A card over the dimmed app: who is signed in, since when the session is locked,
// unlock with the person's own passkey or the password, or sign out.
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { LockKeyhole } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError, isPasskeyCancel } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { safeNext } from '@/lib/next-path';

interface LockState {
  user: { displayName: string; firstName?: string };
  session: { locked: boolean; lockedAt?: string | null; lockAfterMinutes?: number; hasPasskey?: boolean };
}

const noSubscription = () => () => undefined;
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

/** `unsaved`: the session locked while a change was being sent; it was not saved (lib/api.ts). */
export function LockScreen({ next, unsaved = false }: { next?: string; unsaved?: boolean }) {
  const t = useTranslations('auth');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const target = safeNext(next);
  const browserPasskeys = useSyncExternalStore(noSubscription, browserSupportsWebAuthn, () => null);
  const [state, setState] = useState<LockState | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ title: string; text?: string } | null>(
    unsaved ? { title: t('not-saved'), text: t('not-saved-locked') } : null,
  );

  useEffect(() => {
    api<LockState>('/auth/session', { background: true })
      .then((result) => (result.session.locked ? setState(result) : router.replace(target)))
      .catch(() => router.replace('/login'));
  }, [router, target]);

  function handle(error: unknown) {
    if (error instanceof ApiError && (error.code === 'UNLOCK_ATTEMPTS_EXHAUSTED' || error.code === 'UNAUTHENTICATED')) {
      router.replace('/login');
      return;
    }
    if (error instanceof ApiError && (error.code === 'INVALID_CREDENTIALS' || error.code === 'PASSKEY_VERIFICATION_FAILED')) {
      const left = Number(error.detail('attemptsLeft') ?? 0);
      setProblem({
        title: error.code === 'INVALID_CREDENTIALS' ? t('wrong-password') : t('passkey-failed'),
        text: left ? t('2-attempts-left-then-a', { count: left }) : undefined,
      });
      return;
    }
    setProblem({ title: tErrors('something-went-wrong') });
  }

  async function unlockWithPasskey() {
    setBusy(true);
    setProblem(null);
    try {
      const { challengeId, options } = await api<{
        challengeId: string;
        options: Parameters<typeof startAuthentication>[0]['optionsJSON'];
      }>('/auth/unlock/passkey/options', { body: {} });
      const response = await startAuthentication({ optionsJSON: options });
      await api('/auth/unlock/passkey/verify', { body: { challengeId, response } });
      router.replace(target);
    } catch (error) {
      if (!isPasskeyCancel(error)) handle(error);
    } finally {
      setBusy(false);
    }
  }

  async function unlockWithPassword(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api('/auth/unlock/password', { body: { password } });
      router.replace(target);
    } catch (error) {
      setPassword('');
      handle(error);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api('/auth/logout', { body: {} }).catch(() => undefined);
    router.replace('/login');
  }

  const canUsePasskey = state?.session.hasPasskey === true && browserPasskeys === true;
  const passkeyUnavailable = state?.session.hasPasskey === true && browserPasskeys === false;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-fg/40 px-4 py-10">
      {state ? (
        <section
          aria-labelledby="lock-name"
          className="flex w-full max-w-[19.125rem] flex-col gap-4 rounded-lg bg-raised p-6 text-fg shadow-lg sm:max-w-[19rem]"
        >
          <div className="flex flex-col items-center gap-1 text-center">
            <span
              aria-hidden
              className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary-subtle text-sm font-medium text-fg-brand"
            >
              {initials(state.user.displayName)}
            </span>
            <h1 id="lock-name" className="text-base font-semibold">
              {state.user.displayName}
            </h1>
            {state.session.lockedAt && state.session.lockAfterMinutes ? (
              <p className="text-xs text-fg-muted">
                {t('locked-since', { time: formatTime(new Date(state.session.lockedAt)), minutes: state.session.lockAfterMinutes })}
              </p>
            ) : null}
          </div>
          {problem ? (
            <Alert tone="danger" title={problem.title}>
              {problem.text}
            </Alert>
          ) : null}
          {passkeyUnavailable ? (
            <Alert tone="neutral" title={t('passkeys-not-available-on-this')}>
              {t('please-unlock-with-your-password')}
            </Alert>
          ) : null}
          {canUsePasskey ? (
            <>
              <Button onClick={unlockWithPasskey} disabled={busy}>
                <LockKeyhole aria-hidden />
                {t('unlock-with-passkey')}
              </Button>
              <p className="text-center text-xs text-fg-muted">{t('or-with-password')}</p>
            </>
          ) : null}
          <form onSubmit={unlockWithPassword} className="flex flex-col gap-3" noValidate>
            <Field label={t('password')} htmlFor="password">
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                invalid={problem !== null}
                autoFocus={!canUsePasskey}
              />
            </Field>
            <Button type="submit" variant="secondary" disabled={busy || !password}>
              {t('unlock')}
            </Button>
          </form>
          <button type="button" onClick={signOut} className="self-center text-sm text-fg-brand underline-offset-4 hover:underline">
            {t('not-you-sign-out', { name: state.user.firstName ?? state.user.displayName })}
          </button>
        </section>
      ) : null}
    </main>
  );
}
