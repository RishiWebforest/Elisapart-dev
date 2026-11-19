'use client';
// "End view" (SA-14): used by the banner across the shell and by the View as user page.
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';

/** Ends the running view and opens the View as user page with the note about it. */
export function useEndView(): { endView: () => Promise<void>; busy: boolean } {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function endView() {
    setBusy(true);
    try {
      const ended = await api<{ id: string }>('/admin/view-as/end', { body: {} });
      router.push(`/settings/view-as?ended=${ended.id}`);
    } catch {
      // Already over (time limit, or ended in another tab): the page shows the current state.
      router.push('/settings/view-as');
    } finally {
      router.refresh();
      setBusy(false);
    }
  }
  return { endView, busy };
}
