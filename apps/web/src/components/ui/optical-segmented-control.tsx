'use client';

import { clsx } from 'clsx';
import type { ReactElement, ReactNode, Ref } from 'react';
import styles from './optical-segmented-control.module.css';

interface OpticalOption<T extends string> {
  value: T;
  label: string;
  ariaLabel?: string;
  icon?: ReactNode;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}

interface OpticalSegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly OpticalOption<T>[];
  onChange: (value: T) => void;
  className?: string;
}

/** Mutually exclusive controls using inherited Aero materials. */
export function OpticalSegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className
}: OpticalSegmentedControlProps<T>): ReactElement {
  return (
    <nav
      className={clsx(styles.shell, className)}
      aria-label={label}
    >
      {options.map(option => (
        <button
          key={option.value}
          ref={option.buttonRef}
          type="button"
          className={styles.item}
          aria-label={option.ariaLabel}
          aria-pressed={option.value === value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          <span>{option.label}</span>
        </button>
      ))}
    </nav>
  );
}
