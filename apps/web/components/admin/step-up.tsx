'use client';
// The identity check before a critical action (A-21): when the server answers STEP_UP_REQUIRED, this
// dialog asks for the passkey or the password and then repeats the action.
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { LockKeyhole } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError, isPasskeyCancel } from '@/lib/api';

type Action = () => Promise<void>;
interface Pending {
  action: Action;
  onError: (error: unknown) => void;
  onCancel?: () => void;
}

const noSubscription = () => () => undefined;

/**
 * `guarded(action, onError)` runs the action. A refusal for a missing identity check opens the
 * dialog and repeats the action afterwards; every other failure goes to `onError`.
 */
export function useStepUp(): {
  guarded: (action: Action, onError: (error: unknown) => void, onCancel?: () => void) => Promise<void>;
  dialog: ReactNode;
} {
  const t = useTranslations('auth');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const canPasskey = useSyncExternalStore(noSubscription, browserSupportsWebAuthn, () => false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** `onCancel` runs when the person closes the dialog without confirming: the form is usable again. */
  async function guarded(action: Action, onError: (error: unknown) => void, onCancel?: () => void) {
    try {
      await action();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'STEP_UP_REQUIRED') setPending({ action, onError, onCancel });
      else onError(error);
    }
  }

  function cancel() {
    pending?.onCancel?.();
    setPending(null);
    setPassword('');
    setProblem(null);
  }

  async function confirm(method: 'passkey' | 'password', event?: FormEvent) {
    event?.preventDefault();
    const retry = pending;
    setProblem(null);
    setBusy(true);
    try {
      if (method === 'passkey') {
        const { challengeId, options } = await api<{
          challengeId: string;
          options: Parameters<typeof startAuthentication>[0]['optionsJSON'];
        }>('/auth/step-up/passkey/options', { body: {} });
        await api('/auth/step-up/passkey/verify', { body: { challengeId, response: await startAuthentication({ optionsJSON: options }) } });
      } else {
        await api('/auth/step-up/password', { body: { password } });
      }
      setPending(null);
      setPassword('');
      if (retry) await guarded(retry.action, retry.onError, retry.onCancel);
    } catch (error) {
      if (isPasskeyCancel(error)) return;
      if (error instanceof ApiError && error.code === 'UNLOCK_ATTEMPTS_EXHAUSTED') router.replace('/login');
      else if (method === 'passkey') setProblem(t('passkey-failed'));
      else {
        const left = error instanceof ApiError ? Number(error.detail('attemptsLeft') ?? 0) : 0;
        setProblem(left ? `${t('wrong-password')} · ${t('2-attempts-left-then-a', { count: left })}` : t('wrong-password'));
      }
    } finally {
      setBusy(false);
    }
  }

  const dialog = (
    <Dialog open={pending !== null} onClose={cancel} title={t('confirm-identity')} closeLabel={tCommon('cancel')}>
      <p className="text-sm text-fg-muted">{t('confirm-identity-text')}</p>
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {canPasskey ? (
        <>
          <Button onClick={() => void confirm('passkey')} disabled={busy}>
            <LockKeyhole aria-hidden />
            {t('confirm-with-passkey')}
          </Button>
          <p className="text-center text-xs text-fg-muted">{t('or-with-password')}</p>
        </>
      ) : null}
      <form onSubmit={(event) => void confirm('password', event)} className="flex flex-col gap-3">
        <Field label={t('password')} htmlFor="admin-step-up-password">
          <Input
            id="admin-step-up-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={!password || busy}>
          {tCommon('confirm')}
        </Button>
      </form>
    </Dialog>
  );
  return { guarded, dialog };
}
