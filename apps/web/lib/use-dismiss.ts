'use client';
import { useEffect, type RefObject } from 'react';

/** A menu or popover that closes on a click or tap beside it and on Esc. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Inside a dialog, Esc closes the popover first, not the dialog around it.
      event.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
    // `close` is a state setter wrapped per render; the effect follows `open` alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ref]);
}
