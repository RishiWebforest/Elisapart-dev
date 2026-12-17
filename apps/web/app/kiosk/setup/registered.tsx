'use client';
// KIO-03 "registered" (frame 82:4569): the phone's hotel and name; the PIN pad follows on its own after a moment.
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/admin/badge';
import { KioskFrame } from '@/components/kiosk/kiosk-frame';
import { Button } from '@/components/ui/button';

/** How long the card stays before the PIN pad opens (the frame's "starts in 3 seconds"). */
const START_AFTER_SECONDS = 3;

export function KioskRegistered({ hotel, name }: { hotel: string; name: string }) {
  const t = useTranslations('kiosk');
  const router = useRouter();
  const [left, setLeft] = useState(START_AFTER_SECONDS);
  useEffect(() => {
    if (left <= 0) {
      router.replace('/kiosk');
      return undefined;
    }
    const timer = setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [left, router]);
  return (
    <KioskFrame hotel={hotel} terminal={t('terminal-name', { name })} footer={t('staff-only')} className="justify-center">
      <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-surface p-6 text-center">
        <h1 className="text-lg font-semibold text-fg">{t('device-registered')}</h1>
        <p className="text-sm text-fg-muted">{t('registered-text', { hotel, name })}</p>
        <Badge tone="success">{t('active')}</Badge>
        <p className="text-xs text-fg-muted">{t('pin-entry-starts-in-seconds', { seconds: Math.max(left, 0) })}</p>
        <Button size="large" className="w-full" onClick={() => router.replace('/kiosk')}>
          {t('start-now')}
        </Button>
      </div>
    </KioskFrame>
  );
}
