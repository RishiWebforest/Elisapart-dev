// Design: KpiTile (Figma 31:1495): a label and a figure in a card. First used by ADM-07's counts (step 6, part 2);
// the trend and the comparison period of the frame join when a screen needs them (OWN-01). Put the tiles in a grid.
import { cn } from '@/lib/cn';

export function KpiTile({
  label,
  value,
  className,
  ...data
}: { label: string; value: string | number; className?: string } & Record<`data-${string}`, string | undefined>) {
  return (
    <div className={cn('flex flex-col gap-1 rounded-lg border border-border bg-surface p-4', className)} {...data}>
      <p className="text-xs font-medium text-fg-muted">{label}</p>
      <p className="text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
    </div>
  );
}
