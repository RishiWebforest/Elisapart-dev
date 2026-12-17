'use client';
// The live pages (EMP-04, EMP-08; part 2 plan, D-20) ask the server again every minute while they are open and
// visible, and at once when they become visible again. No other technique: the page's own data, read anew.
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export function useRefreshEvery(ms = 60_000): void {
  const router = useRouter();
  useEffect(() => {
    const visible = () => document.visibilityState === 'visible';
    const timer = setInterval(() => {
      if (visible()) router.refresh();
    }, ms);
    const onChange = () => {
      if (visible()) router.refresh();
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, [router, ms]);
}
