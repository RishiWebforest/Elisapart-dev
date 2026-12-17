'use client';
// Build step 6, T-3: "PIN vergeben" / "PIN neu vergeben" on ADM-18's PIN card and on ADM-20's PIN card. A new PIN for a
// person who has one is confirmed first (the old one stops at once). The portal draws the PIN and answers it once: it is
// shown here once, and nobody can read it again, only give a new one.
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { api, ApiError } from '@/lib/api';

export function AssignPin({
  employeeId,
  name,
  active,
  onDone,
  variant = 'ghost',
}: {
  employeeId: string;
  name: string;
  /** The person has an active PIN: the button says "PIN neu vergeben" and asks first. */
  active: boolean;
  /** Called after the PIN was shown and closed (the page reloads its data). */
  onDone: () => void;
  variant?: 'ghost' | 'outline';
}) {
  const t = useTranslations('timesettings');
  const tCommon = useTranslations('common');
  const [confirming, setConfirming] = useState(false);
  const [pin, setPin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function assign() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await api<{ pin: string }>(`/admin/employees/${employeeId}/kiosk-pin`, { body: {} });
      setConfirming(false);
      setPin(answer.pin);
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'INVALID_STATE' ? t('pin-not-possible') : t('pin-failed'));
    } finally {
      setBusy(false);
    }
  }

  function closePin() {
    setPin(null);
    onDone();
  }

  return (
    <>
      <Button
        variant={variant}
        size="small"
        disabled={busy}
        data-assign-pin={employeeId}
        onClick={() => (active ? setConfirming(true) : void assign())}
      >
        {active ? t('reassign-pin') : t('assign-pin')}
      </Button>
      {problem && !confirming ? (
        <p role="alert" className="basis-full text-end text-xs text-status-danger-fg">
          {problem}
        </p>
      ) : null}
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t('reassign-title')}
        closeLabel={tCommon('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {tCommon('cancel')}
            </Button>
            <Button disabled={busy} onClick={() => void assign()}>
              {t('reassign-pin')}
            </Button>
          </>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <p className="text-sm">{t('reassign-text', { name })}</p>
      </Dialog>
      <Dialog
        open={pin !== null}
        onClose={closePin}
        title={t('pin-for', { name })}
        closeLabel={tCommon('close')}
        footer={<Button onClick={closePin}>{t('pin-noted')}</Button>}
      >
        <p className="text-center font-mono text-4xl font-semibold tracking-[0.4em] text-fg" data-new-pin>
          {pin}
        </p>
        <p className="text-sm text-fg-muted">{t('pin-shown-once', { name })}</p>
      </Dialog>
    </>
  );
}
