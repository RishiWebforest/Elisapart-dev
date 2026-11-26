'use client';
// UI rule U-13 (COM-30): the one way to pick a person or a value. The field looks like a dropdown and
// opens a sheet: a dialog on desktop, a sheet from the bottom edge on the phone (BottomSheet, U-12).
// In it: a search box, the results with a second line (department, address, "local"), "Load more" while
// there are more, and a plain sentence when nothing is found. A tap on a row chooses it and closes.
// The list is searched and handed out in parts by the server (rule PK-1): `load` reads one part.
import { ChevronsUpDown, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

export interface PickItem {
  id: string;
  label: string;
  /** The second line: what tells two entries of the same name apart. */
  sub?: string | null;
  /** A short mark at the end of the row ("Local"). */
  mark?: string | null;
}

export interface PickPart {
  items: PickItem[];
  nextCursor: string | null;
  /** A sentence under the list, e.g. how many deactivated values are not offered. */
  note?: string | null;
}

/** Reads one part of the list: the entries that match `q`, after the marker `cursor`. */
export type PickLoader = (q: string, cursor: string | null) => Promise<PickPart>;

/** A loader over a list the page already holds: searched here, handed out 20 at a time. */
export function listLoader(items: readonly PickItem[]): PickLoader {
  return (q, cursor) => {
    const wanted = q.trim().toLowerCase();
    const found = wanted ? items.filter((item) => `${item.label} ${item.sub ?? ''}`.toLowerCase().includes(wanted)) : items;
    const start = Number(cursor ?? 0) || 0;
    return Promise.resolve({ items: found.slice(start, start + 20), nextCursor: start + 20 < found.length ? String(start + 20) : null });
  };
}

export function PickerField({
  id,
  value,
  onChange,
  load,
  title,
  placeholder,
  searchLabel,
  invalid,
  disabled,
  clearable,
}: {
  id: string;
  /** The chosen entry: its id, and its name for the field. */
  value: { id: string; label: string } | null;
  onChange: (item: PickItem | null) => void;
  load: PickLoader;
  /** The sheet's title: what is being picked ("Choose the responsible person"). */
  title: string;
  placeholder?: string;
  searchLabel?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Offers "no choice" in the sheet, for a field that may stay empty. */
  clearable?: boolean;
}) {
  const t = useTranslations('common');
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        id={id}
        aria-haspopup="dialog"
        data-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={cn(
          'flex h-11 w-full items-center justify-between gap-2 rounded-sm border border-border-control bg-surface px-3 text-start text-base md:h-[var(--control-height)] md:text-sm',
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50',
          invalid && 'border-status-danger-fg',
        )}
      >
        <span className={cn('min-w-0 truncate', !value && 'text-fg-subtle')}>{value?.label ?? placeholder ?? t('please-choose')}</span>
        <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-fg-muted" />
      </button>
      {open ? (
        <PickerSheet
          title={title}
          searchLabel={searchLabel ?? t('search')}
          chosen={value?.id ?? null}
          load={load}
          clearable={Boolean(clearable && value)}
          onClose={() => setOpen(false)}
          onChoose={(item) => {
            setOpen(false);
            onChange(item);
          }}
        />
      ) : null}
    </>
  );
}

function PickerSheet({
  title,
  searchLabel,
  chosen,
  load,
  clearable,
  onClose,
  onChoose,
}: {
  title: string;
  searchLabel: string;
  chosen: string | null;
  load: PickLoader;
  clearable: boolean;
  onClose: () => void;
  onChoose: (item: PickItem | null) => void;
}) {
  const t = useTranslations('common');
  const [q, setQ] = useState('');
  const [state, setState] = useState<{ q: string; items: PickItem[]; nextCursor: string | null; note: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // The newest request counts: an answer to an older search text is dropped.
  const request = useRef(0);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);

  useEffect(() => {
    const mine = (request.current += 1);
    // A short wait while typing, so each letter does not ask the server.
    const timer = setTimeout(
      () => {
        loader
          .current(q.trim(), null)
          .then((part) => {
            if (request.current !== mine) return;
            setFailed(false);
            setState({ q, items: part.items, nextCursor: part.nextCursor, note: part.note ?? null });
          })
          .catch(() => {
            if (request.current === mine) setFailed(true);
          });
      },
      q ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [q]);

  async function more() {
    if (!state?.nextCursor || busy) return;
    const mine = request.current;
    setBusy(true);
    try {
      const part = await loader.current(state.q.trim(), state.nextCursor);
      if (request.current !== mine) return;
      const seen = new Set(state.items.map((item) => item.id));
      setState({ ...state, items: [...state.items, ...part.items.filter((item) => !seen.has(item.id))], nextCursor: part.nextCursor });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={title}
      closeLabel={t('close')}
      footer={
        <>
          {clearable ? (
            <Button variant="outline" onClick={() => onChoose(null)}>
              {t('no-choice')}
            </Button>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
        </>
      }
    >
      <div data-picker className="relative">
        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
        {/* The sheet is opened to search: the box has the cursor at once. */}
        <Input
          type="search"
          autoFocus
          aria-label={searchLabel}
          placeholder={searchLabel}
          className="ps-9"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {failed ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {t('load-more-failed')}
        </p>
      ) : null}
      <ul aria-busy={state === null} className="flex min-h-40 flex-col gap-1">
        {(state?.items ?? []).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              data-pick={item.id}
              aria-pressed={item.id === chosen}
              onClick={() => onChoose(item)}
              className={cn(
                'flex w-full items-center gap-3 rounded-md border border-transparent px-3 py-2 text-start text-sm hover:bg-muted',
                item.id === chosen && 'border-border-control bg-muted',
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.label}</span>
                {item.sub ? <span className="block truncate text-xs text-fg-muted">{item.sub}</span> : null}
              </span>
              {item.mark ? (
                <span className="shrink-0 rounded-full bg-status-neutral-bg px-2 py-0.5 text-xs text-status-neutral-fg">{item.mark}</span>
              ) : null}
            </button>
          </li>
        ))}
        {state && state.items.length === 0 && !failed ? (
          <li className="px-3 py-6 text-center text-sm text-fg-muted">{t('nothing-found')}</li>
        ) : null}
      </ul>
      {state?.nextCursor ? (
        <div className="flex justify-center">
          <Button variant="outline" size="small" disabled={busy} onClick={() => void more()}>
            {t('load-more')}
          </Button>
        </div>
      ) : null}
      {state?.note ? <p className="text-xs text-fg-muted">{state.note}</p> : null}
    </BottomSheet>
  );
}
