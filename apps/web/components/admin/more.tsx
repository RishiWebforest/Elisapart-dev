'use client';
// UI rule U-10: a list that grows without end (a log, a history) shows its newest part and a "more"
// button that adds the next part below, as often as there is one. Nothing is cut off silently: while
// the button shows, older entries exist. Lists that page are rule U-2 (Pagination).
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Page } from '@/lib/api';

interface State<T> {
  /** The marker the first part came with: a new first part (the page was loaded again) starts over. */
  from: string | null;
  added: T[];
  cursor: string | null;
}

/**
 * `first` and `firstCursor` come with the page; `load` reads the part after a marker (`apiPage`).
 * Returns every row so far, and the button's state while more exist.
 */
export function useMore<T extends { id: string }>(
  first: readonly T[],
  firstCursor: string | null,
  load: (cursor: string) => Promise<Page<T[]>>,
) {
  const [state, setState] = useState<State<T>>({ from: firstCursor, added: [], cursor: firstCursor });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = state.from === firstCursor ? state : { from: firstCursor, added: [], cursor: firstCursor };
  const seen = new Set(first.map((row) => row.id));
  const rows = [...first, ...current.added.filter((row) => !seen.has(row.id))];

  async function more() {
    if (!current.cursor || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const next = await load(current.cursor);
      setState({ from: firstCursor, added: [...current.added, ...next.data], cursor: next.meta.nextCursor ?? null });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return { rows, more: current.cursor ? { busy, failed, load: more } : null };
}

/** The button under the list; nothing when the list is complete. */
export function More({ more }: { more: { busy: boolean; failed: boolean; load: () => void } | null }) {
  const t = useTranslations('common');
  if (!more) return null;
  return (
    <div className="flex flex-col items-center gap-2 pt-1">
      <Button variant="outline" size="small" disabled={more.busy} onClick={more.load}>
        {t('load-more')}
      </Button>
      {more.failed ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {t('load-more-failed')}
        </p>
      ) : null}
    </div>
  );
}
