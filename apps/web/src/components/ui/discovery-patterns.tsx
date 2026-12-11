'use client';

import { SlidersHorizontal, Minus, Plus, ArrowRight } from 'lucide-react';
import type { ReactElement, ReactNode, Ref } from 'react';
import { Button } from './button';
import { ProductDisclosure } from './product-workflow';
import styles from './discovery-patterns.module.css';

export function ResultsHeading({title, id, count, headingRef}: {title: string; id?: string; count?: ReactNode; headingRef?: Ref<HTMLHeadingElement>}): ReactElement {
  return <div className={styles.resultHeading}><h2 id={id} ref={headingRef} tabIndex={id || headingRef ? -1 : undefined}>{title}</h2>{count != null && <p className="result-count" role="status">{count}</p>}</div>;
}

export function SearchSummary({title, description, expanded, controlsId, onToggle}: {title: ReactNode; description: ReactNode; expanded: boolean; controlsId: string; onToggle: () => void}): ReactElement {
  return <div className={`${styles.searchSummary} aero-optical`} data-aero-material="panel"><div><strong>{title}</strong><p>{description}</p></div><Button appearance="product" tone="secondary" aria-expanded={expanded} aria-controls={controlsId} onClick={onToggle}>{expanded ? 'Hide search' : 'Edit search'}</Button></div>;
}

export function FilterRail({label, applied, hidden, expanded, controlsId, revision, onExpandedChange, children}: {label: string; applied: boolean; hidden?: boolean; expanded: boolean; controlsId: string; revision?: number; onExpandedChange: (value: boolean) => void; children: ReactNode}): ReactElement {
  return <aside className={`${styles.filters} aero-optical`} data-aero-material="panel" aria-label={label} hidden={hidden}>
    <div className={styles.filterHeading}><h2><SlidersHorizontal size={18} aria-hidden="true"/> Filters</h2>{applied && <span>Applied</span>}<Button appearance="product" tone="secondary" className={styles.filterToggle} aria-expanded={expanded} aria-controls={controlsId} onClick={() => onExpandedChange(!expanded)}>{expanded ? 'Hide' : 'Show'} filters</Button></div>
    <div key={revision} id={controlsId} className={styles.filterControls} data-open={expanded} onInvalid={() => onExpandedChange(true)}>{children}</div>
  </aside>;
}

export function FilterGroup({title, defaultOpen, columns, children}: {title: string; defaultOpen?: boolean; columns?: 'pair'; children: ReactNode}): ReactElement {
  return <ProductDisclosure title={title} variant="compact" defaultOpen={defaultOpen} className={`${styles.filterGroup}${columns === 'pair' ? ` ${styles.priceGroup}` : ''}`}>{children}</ProductDisclosure>;
}

export function FilterApply({form}: {form: string}): ReactElement {
  return <Button appearance="product" tone="secondary" type="submit" form={form} className={styles.apply}>Apply filters <ArrowRight aria-hidden="true"/></Button>;
}

/** Domain owns input, validation and stepping; this component owns the control geometry. */
export function SearchCounter({id, label, icon, className, decrementLabel, incrementLabel, atMinimum, onStep, children, feedback}: {id: string; label: string; icon?: ReactNode; className?: string; decrementLabel: string; incrementLabel: string; atMinimum: boolean; onStep: (delta: number) => void; children: ReactNode; feedback?: ReactNode}): ReactElement {
  return <div className={`aero-console-field ${className ?? ''}`}><label htmlFor={id}>{icon}{label}</label><div className="aero-search-counter"><Button appearance="product" tone="secondary" aria-label={decrementLabel} disabled={atMinimum} onClick={() => onStep(-1)}><Minus aria-hidden="true"/></Button>{children}<Button appearance="product" tone="secondary" aria-label={incrementLabel} onClick={() => onStep(1)}><Plus aria-hidden="true"/></Button></div>{feedback}</div>;
}
