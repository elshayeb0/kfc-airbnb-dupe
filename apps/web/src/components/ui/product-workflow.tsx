'use client';

import { ChevronDown } from 'lucide-react';
import {
  useId,
  type ComponentProps,
  type ReactElement,
  type ReactNode
} from 'react';
import styles from './product-workflow.module.css';
import { Breadcrumb } from './breadcrumb';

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
  variant?: 'card' | 'row' | 'compact';
  defaultOpen?: boolean;
  className?: string;
  summaryLabel?: string;
  onToggle?: ComponentProps<'details'>['onToggle'];
}

export function ProductDisclosure({
  title, description, icon, children,
  variant = 'row', onToggle, defaultOpen,
  className, summaryLabel
}: DisclosureProps): ReactElement {
  return (
    <details
      data-aero-product="disclosure"
      className={[
        styles.disclosure,
        variant === 'card' ? styles.searchCard :
          variant === 'compact' ? styles.compact : styles.row,
        className ?? ''
      ].join(' ')}
      open={defaultOpen}
      onInvalidCapture={variant === 'compact'
        ? event => { event.currentTarget.open = true; }
        : undefined}
      onToggle={onToggle}
    >
      <summary className={styles.summary} aria-label={summaryLabel}>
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

/** Shared heading for consumer travel and transaction workspaces. */
export function TransactionHeading({
  ancestors, current, title, description, action, titleClassName, headingProps
}: {
  ancestors: readonly { label: string; href: string }[];
  current: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  titleClassName?: string;
  headingProps?: Omit<ComponentProps<'h1'>, 'children' | 'className'>;
}): ReactElement {
  return <header className={styles.transactionHeading}>
    <div className={styles.transactionHeadingCopy}>
      <Breadcrumb ancestors={ancestors} current={current}/>
      <h1 {...headingProps} className={titleClassName}>{title}</h1>
      {description && <div className={styles.transactionDescription}>{description}</div>}
    </div>
    {action && <div className={styles.transactionHeadingAction}>{action}</div>}
  </header>;
}

/** Shared functional section heading; preserve native heading refs and IDs. */
export function TransactionSectionHeading({
  title, description, icon, headingProps
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  headingProps?: Omit<ComponentProps<'h2'>, 'children'>;
}): ReactElement {
  return <div className={styles.transactionSectionHeading}>
    {icon && <span className={styles.transactionMarker} aria-hidden="true">{icon}</span>}
    <div>
      <h2 {...headingProps}>{title}</h2>
      {description && <p>{description}</p>}
    </div>
  </div>;
}

/** Solid, theme-aware summary material shared by booking workspaces. */
export function TransactionLedger({
  as, className, children, ...props
}: ComponentProps<'aside'> & {
  as?: 'aside' | 'section';
}): ReactElement {
  const Tag = as ?? 'aside';
  return <Tag
    {...props}
    data-aero-transaction="ledger"
    className={[styles.transactionLedger, className].filter(Boolean).join(' ')}
  >{children}</Tag>;
}
