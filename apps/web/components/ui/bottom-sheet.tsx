'use client';
// UI rule U-12 (design: the "More" sheet of COM-05, the phone form of the COM-30 picker): a sheet that
// comes up from the bottom edge on the phone and is a centred dialog from tablet width up. On the
// native <dialog> element, like Dialog: focus trap, Escape and the backdrop come from the browser.
import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function BottomSheet({
  open,
  onClose,
  title,
  subtitle,
  closeLabel,
  children,
  footer,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  closeLabel: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      // A tap on the dimmed page beside the sheet closes it; the dialog element itself is that area.
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      aria-labelledby={titleId}
      className={cn(
        'mb-0 mt-auto max-h-[90dvh] w-full max-w-none rounded-t-2xl border border-border bg-raised p-0 text-fg backdrop:bg-black/40',
        'sm:m-auto sm:w-[min(100%-2rem,35rem)] sm:rounded-lg',
        className,
      )}
    >
      <div className="flex max-h-[90dvh] flex-col">
        <span aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border-control sm:hidden" />
        <div className="flex items-start justify-between gap-4 p-5 pb-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold">
              {title}
            </h2>
            {subtitle ? <p className="text-sm text-fg-muted">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="-me-2 -mt-1 rounded-sm p-2 text-fg-muted hover:bg-muted"
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-5">{children}</div>
        {footer ? (
          <div className="flex gap-2 border-t border-border p-5 [&>*]:flex-1 sm:justify-end sm:[&>*]:flex-none">{footer}</div>
        ) : null}
      </div>
    </dialog>
  );
}
