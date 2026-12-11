'use client';

import { ChevronDown } from 'lucide-react';
import {
  useId,
  type ComponentProps,
  type ReactElement,
  type ReactNode
} from 'react';
import styles from './product-workflow.module.css';

interface SurfaceProps {
  title: string;
  children: ReactNode;
  plain?: boolean;
  className?: string;
}

export function ProductSurface({
  title, children, plain = false, className
}: SurfaceProps): ReactElement {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      data-aero-product="surface"
      className={[
        styles.surface,
        plain ? styles.plain : '',
        className ?? ''
      ].filter(Boolean).join(' ')}
    >
      <h2 id={headingId} className={styles.surfaceHeading}>
        {title}
      </h2>
      {children}
    </section>
  );
}

interface DisclosureProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  children: ReactNode;
  variant?: 'card' | 'row';
  onToggle?: ComponentProps<'details'>['onToggle'];
}

export function ProductDisclosure({
  title, description, icon, children,
  variant = 'row', onToggle
}: DisclosureProps): ReactElement {
  return (
    <details
      data-aero-product="disclosure"
      className={[
        styles.disclosure,
        variant === 'card' ? styles.searchCard : styles.row
      ].join(' ')}
      onToggle={onToggle}
    >
      <summary className={styles.summary}>
        {icon && (
          <span className={styles.disclosureIcon} aria-hidden="true">
            {icon}
          </span>
        )}

        <span className={styles.summaryText}>
          <span className={styles.summaryTitle}>{title}</span>
          {description && (
            <span className={styles.summaryDescription}>
              {description}
            </span>
          )}
        </span>

        <ChevronDown
          className={styles.chevron}
          aria-hidden="true"
        />
      </summary>

      <div className={styles.disclosureContent}>
        {children}
      </div>
    </details>
  );
}
