'use client';
// ADM-02 "Copy" (build step 5, part 3; R-15, TIME-09, OQ-50): the drafts of an earlier week into the week shown, the
// whole week, chosen departments or chosen people. Days that already have a shift keep it: the copied shift is
// skipped (default) or added beside it and marked. The result says per person what was made and skipped, and why.
import type { MassResult, RosterWeekView } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { checkClass, selectClass } from '@/components/admin/form';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { api, ApiError } from '@/lib/api';
import { newId } from '@/lib/ids';

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export function CopyDialog({ view, onClose, onDone }: { view: RosterWeekView; onClose: () => void; onDone: (result: MassResult) => void }) {
  const t = useTranslations('rostercopy');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const short = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const [source, setSource] = useState(addDays(view.weekStart, -7));
  const [scope, setScope] = useState<'WEEK' | 'DEPARTMENT' | 'EMPLOYEES'>('WEEK');
  const [departments, setDepartments] = useState<string[]>([]);
  const [people, setPeople] = useState<string[]>([]);
  const [mode, setMode] = useState<'SKIP' | 'MARK'>('SKIP');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<MassResult | null>(null);
  const [requestId] = useState(() => newId());
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));
  const weekLabel = (monday: string) =>
    `${short.format(new Date(`${monday}T00:00:00Z`))}–${short.format(new Date(`${addDays(monday, 6)}T00:00:00Z`))}`;

  async function copy() {
    setBusy(true);
    setProblem(null);
    try {
      const done = await api<MassResult>(`/admin/roster/copies/${requestId}`, {
        body: {
          unitId: view.unitId,
          sourceWeekStart: source,
          targetWeekStart: view.weekStart,
          scope,
          ...(scope === 'DEPARTMENT' ? { departmentIds: departments } : {}),
          ...(scope === 'EMPLOYEES' ? { employeeIds: people } : {}),
          conflictMode: mode,
        },
      });
      setResult(done);
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'NOTHING_TO_COPY' ? t('nothing-to-copy') : t('failed'));
    } finally {
      setBusy(false);
    }
  }

  const KNOWN = ['same_day', 'day_over', 'employeeId.not_in_hotel', 'isHomeOffice.not_authorised', 'shiftModelValueId.no_values'];
  const reason = (key: string) =>
    KNOWN.includes(key) ? t(`reason-${key.replace(/[._]/g, '-').toLowerCase()}` as never) : t('reason-other');
  const ready = scope === 'WEEK' || (scope === 'DEPARTMENT' && departments.length > 0) || (scope === 'EMPLOYEES' && people.length > 0);
  return (
    <Dialog
      open
      onClose={result ? () => onDone(result) : onClose}
      title={t('title')}
      closeLabel={tCommon('close')}
      className="w-[min(100%-2rem,34rem)]"
      footer={
        result ? (
          <Button onClick={() => onDone(result)}>{tCommon('close')}</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button disabled={busy || !ready} onClick={() => void copy()} data-copy>
              {t('copy')}
            </Button>
          </>
        )
      }
    >
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {result ? (
        <div className="flex flex-col gap-3" data-copy-result>
          <Alert
            tone={result.created > 0 ? 'success' : 'warning'}
            title={t('result', { created: result.created, skipped: result.skipped })}
          >
            {result.marked > 0 ? t('result-marked', { count: result.marked }) : null}
          </Alert>
          <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto text-sm">
            {result.people.map((person) => (
              <li key={person.employeeId}>
                <span className="font-medium">{person.name}</span>: {t('person-line', { created: person.created, skipped: person.skipped })}
                {person.reasons.length > 0 ? <span className="text-fg-muted"> ({person.reasons.map(reason).join(', ')})</span> : null}
              </li>
            ))}
          </ul>
          <p className="text-xs text-fg-muted">{t('undo-hint')}</p>
        </div>
      ) : (
        <>
          <label htmlFor="copy-source" className="text-sm font-medium">
            {t('source')}
          </label>
          <select id="copy-source" className={selectClass} value={source} onChange={(e) => setSource(e.target.value)}>
            {[1, 2, 3, 4].map((back) => {
              const monday = addDays(view.weekStart, -7 * back);
              return (
                <option key={monday} value={monday}>
                  {t('weeks-back', { count: back, range: weekLabel(monday) })}
                </option>
              );
            })}
          </select>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">{t('scope')}</legend>
            {(['WEEK', 'DEPARTMENT', 'EMPLOYEES'] as const).map((value) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input type="radio" name="copy-scope" className={checkClass} checked={scope === value} onChange={() => setScope(value)} />
                {t(`scope-${value.toLowerCase()}` as never)}
              </label>
            ))}
          </fieldset>
          {scope === 'DEPARTMENT' ? (
            <fieldset className="flex flex-col gap-1">
              <legend className="sr-only">{t('departments')}</legend>
              {view.departments.map((department) => (
                <label key={department.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className={checkClass}
                    checked={departments.includes(department.id)}
                    onChange={(e) => setDepartments(toggle(departments, department.id, e.target.checked))}
                  />
                  {department.name}
                </label>
              ))}
            </fieldset>
          ) : null}
          {scope === 'EMPLOYEES' ? (
            <fieldset className="flex max-h-48 flex-col gap-1 overflow-y-auto">
              <legend className="sr-only">{t('people')}</legend>
              {view.people.map((person) => (
                <label key={person.employeeId} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className={checkClass}
                    checked={people.includes(person.employeeId)}
                    onChange={(e) => setPeople(toggle(people, person.employeeId, e.target.checked))}
                  />
                  {person.name}
                </label>
              ))}
            </fieldset>
          ) : null}
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">{t('conflicts')}</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="copy-mode" className={checkClass} checked={mode === 'SKIP'} onChange={() => setMode('SKIP')} />
              {t('mode-skip')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="copy-mode" className={checkClass} checked={mode === 'MARK'} onChange={() => setMode('MARK')} />
              {t('mode-mark')}
            </label>
          </fieldset>
          <p className="text-xs text-fg-muted">{t('note')}</p>
        </>
      )}
    </Dialog>
  );
}
