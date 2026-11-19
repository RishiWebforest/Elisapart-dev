'use client';
// How roles, scopes, rights and protected fields are said on the user, rights and role screens.
import type { LevelCell } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate, formatTime, todayInBerlin, TIME_ZONE } from '@/lib/format';

/** Message keys allow letters, digits and hyphens: `hr.salary_view` is stored as `hr-salary-view`. */
export const textKey = (key: string) => key.replace(/[._]/g, '-').toLowerCase();

interface RoleLike {
  key: string;
  name: Record<string, string>;
  kind?: string;
}

/** "Hotelleitung (LA)" for a standard profile, the name alone for a custom role. */
export function useRoleName() {
  const locale = useLocale();
  return (role: RoleLike, withKey = true): string => {
    const name = role.name[locale] ?? role.name.de ?? role.key;
    return withKey && role.kind !== 'CUSTOM' && /^[A-Z]{2,3}$/.test(role.key) ? `${name} (${role.key})` : name;
  };
}

interface ScopeLike {
  scopeType: string;
  unit: { shortName: string } | null;
}

export function useScopeLabel() {
  const t = useTranslations('users');
  return (scope: ScopeLike): string =>
    scope.scopeType === 'UNIT'
      ? (scope.unit?.shortName ?? '—')
      : scope.scopeType === 'ALL_HOTELS'
        ? t('scope-all-hotels')
        : t('scope-group');
}

export function usePermissionName() {
  const t = useTranslations('permissions');
  return (key: string): string => (t.has(textKey(key) as never) ? t(textKey(key) as never) : key);
}

export function useFieldName() {
  const t = useTranslations('fields');
  return (key: string): string => (t.has(textKey(key) as never) ? t(textKey(key) as never) : key);
}

export function useRowName() {
  const t = useTranslations('modules');
  return (rowKey: string): string => (t.has(rowKey as never) ? t(rowKey as never) : rowKey);
}

/** "ja", "teilweise", "eigene", "—": one cell of the Read / Edit / Approve summary. */
export function useCellText() {
  const t = useTranslations('users');
  return (cell: LevelCell): string =>
    cell === 'NONE'
      ? '—'
      : t(`cell-${cell.toLowerCase()}` as 'cell-all' | 'cell-partial' | 'cell-department' | 'cell-own' | 'cell-summary');
}

/** "heute 07:51" on the same Berlin day, otherwise the date. */
export function useRecent() {
  const t = useTranslations('users');
  return (iso: string | null): string => {
    if (!iso) return '—';
    const at = new Date(iso);
    return todayInBerlin(at) === todayInBerlin() ? t('today-at', { time: formatTime(at) }) : formatDate(at);
  };
}

/**
 * The last day a right counts, from its exclusive end ("valid until 27.03." is stored as the start
 * of the 28th in Berlin).
 */
export function lastDay(endIso: string): string {
  return formatDate(new Date(new Date(endIso).getTime() - 1), TIME_ZONE);
}
