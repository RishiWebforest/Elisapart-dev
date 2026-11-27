'use client';
// Sheet: a form panel sliding in from the end edge on desktop, full screen on the phone. Built on the
// native <dialog> like Dialog: focus trap, Escape and the backdrop come from the browser.
import { X } from 'lucide-react';
import { useEffect, useId, useRef, type FormEvent, type ReactNode } from 'react';

export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  closeLabel,
  children,
  footer,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  closeLabel: string;
  children: ReactNode;
  footer: ReactNode;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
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
      aria-labelledby={titleId}
      className="m-0 ms-auto h-dvh max-h-dvh w-full max-w-full bg-raised p-0 text-fg backdrop:bg-black/40 sm:w-[26rem] sm:border-s sm:border-border"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // A sheet opened from inside another (History from a value's sheet) must not submit the outer one.
          event.stopPropagation();
          onSubmit(event);
        }}
        className="flex h-full flex-col"
        noValidate
      >
        <div className="flex items-start justify-between gap-4 p-5 pb-2">
          <div className="flex flex-col gap-1">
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
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">{children}</div>
        <div className="flex flex-col-reverse gap-2 border-t border-border p-5 sm:flex-row sm:justify-end">{footer}</div>
      </form>
    </dialog>
  );
}
