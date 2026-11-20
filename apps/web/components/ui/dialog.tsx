'use client';
// Dialog on the native <dialog> element: focus trap, Escape to close and the backdrop come from the
// browser, so no extra library is needed.
import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Dialog({
  open,
  onClose,
  title,
  closeLabel,
  children,
  footer,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  closeLabel: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Its own id per dialog: a sheet and the identity check over it are open at the same time.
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
      aria-labelledby={titleId}
      className={cn(
        'm-auto w-[min(100%-2rem,28rem)] rounded-lg border border-border bg-raised p-0 text-fg backdrop:bg-black/40',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-4 p-5 pb-0">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <button type="button" onClick={onClose} aria-label={closeLabel} className="-me-2 -mt-1 rounded-sm p-2 text-fg-muted hover:bg-muted">
          <X aria-hidden className="size-5" />
        </button>
      </div>
      <div className="flex flex-col gap-4 p-5">{children}</div>
      {footer ? <div className="flex flex-col-reverse gap-2 border-t border-border p-5 sm:flex-row sm:justify-end">{footer}</div> : null}
    </dialog>
  );
}
