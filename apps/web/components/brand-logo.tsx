// The client's logo (source/brand/elisapart-logo.svg). The original has a white wordmark for dark
// backgrounds; the copy for light backgrounds uses the logo's own dark colour (#1A171B) for it.
/* eslint-disable @next/next/no-img-element -- fixed SVGs; next/image adds nothing here */
import { cn } from '@/lib/cn';

export function BrandLogo({ className }: { className?: string }) {
  const alt = 'elisapart – Apartments am Sommerschloss';
  return (
    <>
      <img src="/brand/elisapart-logo.svg" alt={alt} width={166} height={50} className={cn('dark:hidden', className)} />
      <img src="/brand/elisapart-logo-on-dark.svg" alt={alt} width={166} height={50} className={cn('hidden dark:block', className)} />
    </>
  );
}
