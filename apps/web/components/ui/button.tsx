// Button (design/briefs/01-design-system.md §3, shadcn name). Primary is the leaf green with dark
// text, secondary the brand mauve. 44 px tall on phones (touch target), density height from md up.
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-fg-on-action hover:bg-primary-hover',
        secondary: 'bg-secondary text-fg-on-brand hover:bg-secondary-hover',
        outline: 'border border-border-control bg-surface text-fg hover:bg-muted',
        ghost: 'text-fg hover:bg-muted',
        destructive: 'bg-destructive text-fg-on-brand hover:bg-destructive-hover',
        link: 'text-fg-brand underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-11 px-4 text-sm md:h-[var(--control-height)]',
        large: 'h-12 px-5 text-base',
        small: 'h-9 px-3 text-sm',
        inline: 'h-auto p-0 text-sm',
      },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
