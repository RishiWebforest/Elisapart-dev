'use client';
// ADM-05 "Apply to drafts" (build step 5, part 3; R-14, TIME-10, OQ-49): a changed model's times to the draft shifts
// chosen that still carry other times. Published shifts never change by it; the change can be undone once.
import type { ApplyCandidates, MassResult } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { checkClass } from '@/components/admin/form';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { newId } from '@/lib/ids';

export function ApplyDialog({ valueId, unitId, onClose }: { valueId: string; unitId: string; onClose: () => void }) {
  const t = useTranslations('shiftmodels');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const [data, setData] = useState<ApplyCandidates | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<MassResult | null>(null);
  const [requestId] = useState(() => newId());
  useEffect(() => {
    let alive = true;
    api<ApplyCandidates>(`/admin/shift-models/${valueId}/apply?unitId=${unitId}`).then(
      (next) => {
        if (!alive) return;
        setData(next);
        setChosen(next.candidates.map((c) => c.id));
      },
      () => alive && setProblem(t('apply-failed')),
    );
    return () => {
      alive = false;
    };
  }, [valueId, unitId, t]);

  async function apply() {
    setBusy(true);
    setProblem(null);
    try {
      // Review 08, F-12: each shift with the version shown, so a change made meanwhile is not overwritten.
      const versions = new Map((data?.candidates ?? []).map((c) => [c.id, c.version]));
      const shifts = chosen.map((id) => ({ id, version: versions.get(id) ?? 0 }));
      setResult(await api<MassResult>(`/admin/roster/model-applications/${requestId}`, { body: { unitId, valueId, shifts } }));
    } catch {
      setProblem(t('apply-failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('apply-template-changes-to-drafts')}
      closeLabel={tCommon('close')}
      className="w-[min(100%-2rem,34rem)]"
      footer={
        result ? (
          <Button onClick={onClose}>{tCommon('close')}</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button disabled={busy || chosen.length === 0} onClick={() => void apply()} data-apply>
              {t('apply-count', { count: chosen.length })}
            </Button>
          </>
        )
      }
    >
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {result ? (
        <Alert tone="success" title={t('applied', { count: result.updated })}>
          {t('apply-undo-hint')}
        </Alert>
      ) : null}
      {data && !result ? (
        <>
          <p className="text-sm">{t('apply-intro', { model: data.model.label, times: `${data.model.startTime}–${data.model.endTime}` })}</p>
          {data.candidates.length === 0 ? <Alert tone="info" title={t('apply-none')} /> : null}
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto" data-apply-candidates>
            {data.candidates.map((candidate) => (
              <li key={candidate.id}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className={checkClass}
                    checked={chosen.includes(candidate.id)}
                    onChange={(e) => setChosen(e.target.checked ? [...chosen, candidate.id] : chosen.filter((id) => id !== candidate.id))}
                  />
                  {candidate.name} · {day.format(new Date(`${candidate.shiftDate}T00:00:00Z`))} ·{' '}
                  <span className="tabular-nums">
                    {candidate.startTime}–{candidate.endTime}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {data.publishedCount > 0 ? (
            <p className="text-xs text-fg-muted">{t('apply-published-stay', { count: data.publishedCount })}</p>
          ) : null}
          <p className="text-xs text-fg-muted">{t('published-shifts-never-change-automatically')}</p>
        </>
      ) : null}
    </Dialog>
  );
}
