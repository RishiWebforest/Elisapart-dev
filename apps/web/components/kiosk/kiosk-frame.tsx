// KIO-01 to KIO-03 (frames 47:169, 82:2786, 82:4569; component KioskHeader 82:2396): the reception phone's full
// screen. A charcoal bar with the leaves, the hotel, the phone's name and the clock; the content; one line for staff
// at the foot. No menu and no link out (T-28).
/* eslint-disable @next/next/no-img-element -- a fixed SVG; next/image adds nothing here */
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { KioskClock } from './kiosk-clock';

export function KioskFrame({
  hotel,
  terminal,
  footer,
  banner,
  children,
  className,
}: {
  hotel: string;
  terminal: string;
  footer: string;
  /** Part 4 (frame 151:26808): a line under the bar, "Offline – Buchungen werden zwischengespeichert". */
  banner?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <header className="flex items-center gap-3 bg-sidebar px-4 py-3">
        <img src="/brand/elisapart-mark.svg" alt="" width={23} height={32} className="h-8 w-[23px] shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="truncate text-sm font-semibold text-fg-on-sidebar">{hotel}</p>
          <p className="truncate text-xs text-fg-on-sidebar-muted">{terminal}</p>
        </div>
        <KioskClock />
      </header>
      {banner}
      <main className={cn('mx-auto flex w-full max-w-md flex-1 flex-col p-4', className)}>{children}</main>
      <footer className="px-4 py-2 text-center text-xs text-fg-muted">{footer}</footer>
    </div>
  );
}
