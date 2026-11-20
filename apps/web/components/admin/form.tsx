'use client';
// What every sheet of the user, rights and access screens shares: saving with the identity check,
// the footer buttons, and a group of radio buttons or checkboxes.
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { useStepUp } from '@/components/admin/step-up';
import { Button } from '@/components/ui/button';
import { userErrors, type FormErrors, type Say } from '@/lib/admin-errors';

export const selectClass = 'h-11 w-full rounded-sm border border-border-control bg-surface px-3 text-sm md:h-[var(--control-height)]';
export const checkClass = 'size-4 accent-[var(--color-primary)]';
export const textareaClass = 'w-full rounded-sm border border-border-control bg-surface px-3 py-2 text-base md:text-sm';
export const noErrors: FormErrors = { fields: {} };

/** Form state: errors, busy, and saving through the identity check when the server asks for it. */
export function useSave(onDone: () => void) {
  const t = useTranslations('users');
  const say: Say = (key, values) => t(key as never, values as never);
  const { guarded, dialog } = useStepUp();
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  /** `explain` may give a screen's own message for a failure; without one the shared texts apply. */
  const save = (action: () => Promise<unknown>, explain?: (error: unknown) => FormErrors | undefined) => {
    setBusy(true);
    setErrors(noErrors);
    return guarded(
      async () => {
        await action();
        setBusy(false);
        onDone();
      },
      (error) => {
        setErrors(explain?.(error) ?? userErrors(error, say));
        setBusy(false);
      },
      () => setBusy(false),
    );
  };
  return { errors, setErrors, busy, save, stepUpDialog: dialog };
}

export function SheetFooter({ onClose, busy, label }: { onClose: () => void; busy: boolean; label: string }) {
  const tCommon = useTranslations('common');
  return (
    <>
      <Button variant="outline" onClick={onClose}>
        {tCommon('cancel')}
      </Button>
      <Button type="submit" disabled={busy}>
        {label}
      </Button>
    </>
  );
}

export function Choices({ legend, children, error }: { legend: string; children: ReactNode; error?: string }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {children}
      {error ? <p className="text-sm text-status-danger-fg">{error}</p> : null}
    </fieldset>
  );
}
