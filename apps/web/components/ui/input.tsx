// Input: border/control, red border in the error state, focus ring from border/focus.
import type { InputHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export type InputProps = InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean };

export function Input({ className, invalid, ...props }: InputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        'h-11 w-full rounded-sm border border-border-control bg-surface px-3 text-base text-fg placeholder:text-fg-subtle md:h-[var(--control-height)] md:text-sm',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50',
        invalid && 'border-status-danger-fg',
        className,
      )}
      {...props}
    />
  );
}
