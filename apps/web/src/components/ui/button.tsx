import { cva, type VariantProps } from 'class-variance-authority';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ComponentProps, ReactElement } from 'react';

const buttonVariants = cva('aero-button', {
  variants: { tone: { primary: '', secondary: 'secondary', danger: 'danger' } },
});

type ButtonProps = ComponentProps<'button'> & VariantProps<typeof buttonVariants>;

export function Button({ className, tone, type, ...props }: ButtonProps): ReactElement {
  return <button {...props} type={type ?? 'button'} className={twMerge(clsx(buttonVariants({ tone }), className))} />;
}
