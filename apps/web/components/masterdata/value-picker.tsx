'use client';
// Picking a value of a governed list on a record (COM-30, rule PK-1): the active central values and the
// hotel's own, searched on the server. A local value is marked; the sheet says how many deactivated
// values are not offered. `GET /pick/values`.
import type { PickedValue } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { PickerField, type PickItem, type PickLoader } from '@/components/ui/picker';
import { apiPage } from '@/lib/api';

export function ValuePickerField({
  id,
  listKey,
  unitId,
  value,
  onChange,
  title,
  invalid,
  disabled,
}: {
  id: string;
  listKey: string;
  /** The hotel of the record: it decides which local values are offered. */
  unitId: string;
  value: { id: string; label: string } | null;
  onChange: (item: PickItem | null) => void;
  title: string;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations('pickers');
  const locale = useLocale();
  const load: PickLoader = async (q, cursor) => {
    const params = new URLSearchParams({ listKey, unitId });
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', cursor);
    const page = await apiPage<PickedValue[]>(`/pick/values?${params.toString()}`);
    const hidden = Number(page.meta.hiddenDeactivated ?? 0);
    return {
      items: page.data.map((picked) => ({
        id: picked.id,
        // The name in the person's language where the value has one; the German name is the value's own.
        label: locale === 'en' && picked.labelEn ? picked.labelEn : picked.label,
        sub: locale === 'en' && picked.labelEn ? picked.label : picked.labelEn,
        mark: picked.local ? (picked.toReview ? t('local-to-review') : t('local')) : null,
      })),
      nextCursor: page.meta.nextCursor ?? null,
      note: hidden > 0 ? t('hidden-deactivated', { count: hidden }) : null,
    };
  };
  return (
    <PickerField
      id={id}
      value={value}
      onChange={onChange}
      load={load}
      title={title}
      searchLabel={t('search-value')}
      invalid={invalid}
      disabled={disabled || !unitId}
    />
  );
}
