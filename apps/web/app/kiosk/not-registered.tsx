'use client';
// KIO-01 "device not registered" and KIO-03 "unregistered" (frame 82:4714). The frame shows a code for the hotel
// management; the approved rule T-1 has the hotel management sign in on the phone and set it up there instead.
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { KioskFrame } from '@/components/kiosk/kiosk-frame';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export function KioskNotRegistered() {
  const t = useTranslations('kiosk');
  return (
    <KioskFrame hotel="ELISAPART" terminal={t('title')} footer={t('staff-only')} className="justify-center">
      <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-surface p-6 text-center">
        <h1 className="text-lg font-semibold text-fg">{t('device-not-registered')}</h1>
        <p className="text-sm text-fg-muted">{t('sign-in-to-register')}</p>
        <Link
          href={`/login?next=${encodeURIComponent('/kiosk/setup')}`}
          className={cn(buttonVariants({ variant: 'outline', size: 'large' }), 'w-full')}
        >
          {t('sign-in')}
        </Link>
      </div>
    </KioskFrame>
  );
}
