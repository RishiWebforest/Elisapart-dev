'use client';
// How a module row's stage is said on SA-03 and SA-17: "Pilot · seit 02.03.2026", "Test · Produktion
// ab 01.04.2026", "Aus · ausgeschaltet am 10.03.2026", plus a running parallel run.
import type { ModuleRowView } from '@elisapart/core';
import { useTranslations, type Messages } from 'next-intl';
import { formatDate, formatDay } from '@/lib/format';

type StageKey = 'stage-off' | 'stage-test' | 'stage-pilot' | 'stage-production' | 'stage-setup' | 'stage-archived';
export const stageKey = (stage: string): StageKey => `stage-${stage.toLowerCase()}` as StageKey;

/** `since` is a day (YYYY-MM-DD) for production and an instant otherwise. */
const sinceText = (since: string) => (since.length === 10 ? formatDay(since) : formatDate(new Date(since)));

export function useStageText() {
  const t = useTranslations('units');
  return (row: ModuleRowView): string => {
    const stage = t(stageKey(row.stage));
    let text: string;
    if (row.pendingGoLive) text = t('production-from', { stage, date: formatDay(row.pendingGoLive.effectiveDate) });
    else if (row.stage === 'OFF') text = row.since ? t('off-since', { date: sinceText(row.since) }) : stage;
    else if (row.stage === 'TEST' || !row.since) text = stage;
    else text = t('stage-since', { stage, date: sinceText(row.since) });
    if (row.parallelRun) text += ` · ${t('parallel-until', { date: formatDay(row.parallelRun.plannedEndOn) })}`;
    return text;
  };
}

export function useModuleNames() {
  const tModules = useTranslations('modules');
  return (rows: { key: string }[]) => rows.map((row) => tModules(row.key as keyof Messages['modules'])).join(', ');
}
