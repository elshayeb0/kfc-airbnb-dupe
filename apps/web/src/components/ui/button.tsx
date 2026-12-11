import Link from 'next/link';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ComponentProps, ReactElement } from 'react';
import styles from './button.module.css';

const buttonVariants = cva('aero-button', {
  variants: {
    tone: {
      primary: '',
      secondary: 'secondary',
      danger: 'danger',
      quiet: 'secondary'
    }
  },
});

type ButtonProps =
  ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    appearance?: 'legacy' | 'product';
    density?: 'compact' | 'standard' | 'large';
    loading?: boolean;
  };

export function Button({
  className,
  tone,
  type,
  appearance = 'legacy',
  density = 'standard',
  loading = false,
  disabled,
  ...props
}: ButtonProps): ReactElement {
  if (appearance === 'legacy') {
    return (
      <button
        {...props}
        type={type ?? 'button'}
        disabled={disabled || loading}
        aria-busy={loading || props['aria-busy']}
        className={twMerge(
          clsx(buttonVariants({ tone }), className)
        )}
      />
    );
  }

  return (
    <button
      {...props}
      type={type ?? 'button'}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy']}
      data-aero-button="product"
      data-aero-tone={tone ?? 'primary'}
      data-aero-density={density}
      className={twMerge(clsx(styles.product, className))}
    />
  );
}


type ButtonLinkProps =
  ComponentProps<typeof Link> &
  VariantProps<typeof buttonVariants> & {
    density?: 'compact' | 'standard' | 'large';
  };

export function ButtonLink({
  className,
  tone,
  density = 'standard',
  ...props
}: ButtonLinkProps): ReactElement {
  return (
    <Link
      {...props}
      data-aero-button="product"
      data-aero-tone={tone ?? 'primary'}
      data-aero-density={density}
      className={twMerge(clsx(styles.product, className))}
    />
  );
}
