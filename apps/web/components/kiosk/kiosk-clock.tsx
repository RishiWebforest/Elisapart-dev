'use client';
// The phone's clock in the kiosk bar (KioskHeader 82:2396): hours and minutes in Berlin time, renewed every second so
// the minute turns on time. Before the first tick it shows nothing, so server and phone never disagree.
import { useEffect, useState } from 'react';
import { formatTime } from '@/lib/format';

export function KioskClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return <p className="shrink-0 text-xl font-semibold text-fg-on-sidebar tabular-nums">{now ? formatTime(now) : ''}</p>;
}
