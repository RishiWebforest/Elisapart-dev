// Design: LiveStatusDot (Figma 28:63): a dot and its label. In service, home office and out of house a filled dot,
// a pause a hollow one, sick red (step 7), off grey. The label is always written out (the spec: colleagues see the
// status itself, never only a colour).
import { cn } from '@/lib/cn';

export type DotStatus = 'in-service' | 'pause' | 'home-office' | 'out-of-house' | 'sick' | 'off';

const DOT: Record<DotStatus, string> = {
  'in-service': 'bg-status-active-fg',
  'home-office': 'bg-status-active-fg',
  'out-of-house': 'bg-status-active-fg',
  pause: 'border-2 border-status-active-fg',
  sick: 'bg-status-danger-fg',
  off: 'bg-fg-subtle',
};

export function LiveStatusDot({ status, label, className }: { status: DotStatus; label: string; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-2 text-sm text-fg', className)} data-live-status={status}>
      <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', DOT[status])} />
      {label}
    </span>
  );
}
