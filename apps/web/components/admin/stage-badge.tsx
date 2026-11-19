// The stage of a module or unit as a coloured badge (design: StatusBadge).
import { cn } from '@/lib/cn';

const tones: Record<string, string> = {
  PRODUCTION: 'bg-status-success-bg text-status-success-fg',
  PILOT: 'bg-status-active-bg text-status-active-fg',
  TEST: 'bg-status-warning-bg text-status-warning-fg',
  SETUP: 'bg-status-neutral-bg text-status-neutral-fg',
  OFF: 'bg-status-neutral-bg text-status-neutral-fg',
  ARCHIVED: 'bg-status-neutral-bg text-status-neutral-fg',
};

export function StageBadge({ stage, label }: { stage: string; label: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium', tones[stage] ?? tones.OFF)}>
      {label}
    </span>
  );
}
