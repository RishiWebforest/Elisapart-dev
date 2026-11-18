// The frame of the sign-in screens (COM-01…03): logo and content, a card on wider screens and the
// whole width on a phone, as in the design.
import type { ReactNode } from 'react';
import { BrandLogo } from '@/components/brand-logo';

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-start justify-center px-6 py-12 sm:items-center sm:px-4">
      <div className="flex w-full max-w-[22.875rem] flex-col gap-6 sm:rounded-lg sm:border sm:border-border sm:bg-surface sm:p-6">
        <BrandLogo className="mx-auto h-[3.125rem] w-auto" />
        {children}
      </div>
    </main>
  );
}
