import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils.js';

export const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
  {
    variants: {
      variant: {
        default: 'border-primary/20 bg-primary text-primary-foreground',
        secondary: 'border-border bg-surface-muted text-foreground',
        outline: 'border-border-strong bg-surface text-muted-foreground',
        destructive:
          'border-destructive/30 bg-destructive-surface text-destructive',
        warning: 'border-warning/30 bg-warning-surface text-warning',
        success: 'border-success/30 bg-success-surface text-success',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
