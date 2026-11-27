'use client';
// How an audit entry reads (slice 2d, HI-2): the History panel (COM-16) and the audit search (SA-13)
// say the same things the same way. Field names, kinds of change, parts of a record and coded values
// come from the `history` texts; ids among the values are named by core (`entry.names`); a protected
// value the reader may not see reads "changed".
import type { EntryChange, EntryView } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { dayBefore, formatDateTime, formatDay } from '@/lib/format';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const CODE = /^[A-Z][A-Z0-9_]*$/;

/** camelCase or SNAKE_CASE to kebab-case, as text keys are written. */
export const kebab = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_.\s]+/g, '-')
    .toLowerCase();

export function useEntryText() {
  const t = useTranslations('history');
  const locale = useLocale();
  const has = (key: string) => t.has(key as never);
  const say = (key: string, values?: Record<string, string | number>) => t(key as never, values as never);

  const fieldLabel = (field: string) => (has(`field-${kebab(field)}`) ? say(`field-${kebab(field)}`) : say('other-field', { name: field }));
  const actionLabel = (action: string) => (has(`action-${kebab(action)}`) ? say(`action-${kebab(action)}`) : action);
  const entityLabel = (entity: string) => (has(`entity-${kebab(entity)}`) ? say(`entity-${kebab(entity)}`) : entity);

  function valueText(value: unknown, names: Record<string, string>): string {
    if (value === null || value === undefined || value === '') return say('empty-value');
    if (typeof value === 'boolean') return say(value ? 'yes' : 'no');
    if (typeof value === 'number') return value.toLocaleString(locale);
    if (typeof value === 'string') {
      if (UUID.test(value)) return names[value] ?? say('not-visible');
      if (DAY.test(value)) return formatDay(value);
      if (MOMENT.test(value) && !Number.isNaN(Date.parse(value))) return formatDateTime(new Date(value));
      if (CODE.test(value) && has(`value-${kebab(value)}`)) return say(`value-${kebab(value)}`);
      return value;
    }
    if (Array.isArray(value)) return value.length === 0 ? say('empty-value') : value.map((item) => valueText(item, names)).join(', ');
    if (typeof value === 'object') {
      return Object.values(value as Record<string, unknown>)
        .map((item) => valueText(item, names))
        .join(', ');
    }
    return String(value);
  }

  /** One change as a line: "Status: Open → In progress", "changed" when hidden. */
  function changeText(change: EntryChange, names: Record<string, string>, entity?: string): string {
    const label = fieldLabel(change.field);
    if (change.hidden) return `${label}: ${say('changed-hidden')}`;
    // A hotel assignment keeps its end as the first day without it; people read its last day.
    if (entity === 'EmployeeUnit' && change.field === 'effectiveTo') {
      const last = (value: unknown) => (typeof value === 'string' && DAY.test(value) ? dayBefore(value) : value);
      change = { ...change, old: last(change.old), new: last(change.new) };
    }
    if (change.old === null || change.old === undefined || change.old === '') return `${label}: ${valueText(change.new, names)}`;
    return `${label}: ${valueText(change.old, names)} → ${valueText(change.new, names)}`;
  }

  /** Who: a person's name, "System", or the interface's name. */
  function actorText(entry: EntryView): string {
    if (entry.actor.kind === 'SYSTEM') return 'System';
    return entry.actor.label;
  }

  /** The headline of an entry: its kind, and the part of the record when it is not the record itself. */
  function headline(entry: EntryView): string {
    const action = actionLabel(entry.action);
    if (entry.entity === entry.rootType) return action;
    const part = entityLabel(entry.entity);
    const named = entry.names[entry.entityId];
    return `${action} · ${part}${named ? ` ${named}` : ''}`;
  }

  /** "with support access", "as substitute for …". */
  function extras(entry: EntryView): string[] {
    const notes: string[] = [];
    if (entry.support) notes.push(say('with-support-access'));
    if (entry.actingFor) notes.push(say('as-substitute', { name: entry.actingFor }));
    return notes;
  }

  return { fieldLabel, actionLabel, entityLabel, valueText, changeText, actorText, headline, extras };
}

/** The initials of a name, for the round avatar. */
export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
