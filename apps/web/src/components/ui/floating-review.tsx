'use client';

import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { X, ArrowUpRight } from 'lucide-react';
import { Button } from './button';
import styles from './floating-review.module.css';

interface FloatingReviewProps {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

export function FloatingReview({
  title,
  open,
  onOpenChange,
  children
}: FloatingReviewProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const restoreLauncher = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusPanel = useRef(false);

  useEffect(() => {
    const element = ref.current;

    if (!element || typeof element.showPopover !== 'function') return;

    element.showPopover();

    return () => {
      if (element.matches(':popover-open')) {
        element.hidePopover();
      }
    };
  }, []);

  useEffect(() => {
    if (!open && restoreLauncher.current) {
      restoreLauncher.current = false;
      launcher.current?.focus();
    }

    if (open && focusPanel.current) {
      focusPanel.current = false;
      closeButton.current?.focus();
    }
  }, [open]);

  function dismiss(): void {
    restoreLauncher.current =
      ref.current?.contains(document.activeElement) ?? false;

    onOpenChange(false);
  }

  return (
    <div
      ref={ref}
      popover="manual"
      className={styles.floating}
      data-aero-floating-review=""
      data-expanded={open}
      role="region"
      aria-label={title}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {open ? (
        <div className={styles.panel}>
          <header className={styles.heading}>
            <h2>{title}</h2>

            <Button
              ref={closeButton}
              appearance="product"
              tone="quiet"
              aria-label="Close selection review"
              onClick={dismiss}
              className={styles.close}
            >
              <X aria-hidden="true"/>
            </Button>
          </header>

          <div className={styles.content}>
            {children}
          </div>

          <Button
            appearance="product"
            tone="quiet"
            onClick={dismiss}
            className={styles.compare}
          >
            Keep comparing
          </Button>
        </div>
      ) : (
        <Button
          ref={launcher}
          appearance="product"
          tone="primary"
          onClick={() => {
            focusPanel.current = true;
            onOpenChange(true);
          }}
        >
          View selection
          <ArrowUpRight aria-hidden="true"/>
        </Button>
      )}
    </div>
  );
}
