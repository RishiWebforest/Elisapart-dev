// Alert: a status message with icon, title and text. role="alert" for errors so screen readers
// announce them; "status" for the rest.
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const tones = {
  danger: { box: 'bg-status-danger-bg text-status-danger-fg border-status-danger-fg/40', Icon: CircleAlert },
  warning: { box: 'bg-status-warning-bg text-status-warning-fg border-status-warning-fg/40', Icon: TriangleAlert },
  success: { box: 'bg-status-success-bg text-status-success-fg border-status-success-fg/40', Icon: CircleCheck },
  info: { box: 'bg-status-active-bg text-status-active-fg border-status-active-fg/40', Icon: Info },
  neutral: { box: 'bg-surface text-fg border-border [&_p+div]:text-fg-muted', Icon: Info },
} as const;

export function Alert({
  tone = 'info',
  title,
  children,
  className,
}: {
  tone?: keyof typeof tones;
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  const { box, Icon } = tones[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-md border p-4 text-sm', box, className)}>
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
      <div className="flex flex-col gap-1">
        <p className="font-medium">{title}</p>
        {children ? <div>{children}</div> : null}
      </div>
    </div>
  );
}
