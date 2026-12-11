'use client';

import { useId, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Button } from './button';
import styles from './product-dialog.module.css';

interface ProductDialogProps {
  dialogRef: RefObject<HTMLDialogElement | null>;
  title: string;
  children: ReactNode;
  pending?: boolean;
  variant?: 'calendar';
  onClose?: () => void;
}

export function ProductDialog({
  dialogRef, title, children,
  pending = false, onClose, variant
}: ProductDialogProps): ReactElement {
  const headingId = useId();

  return (
    <dialog
      ref={dialogRef}
      className={variant === 'calendar'
        ? `${styles.dialog} aero-option-surface`
        : styles.dialog}
      data-aero-dialog-variant={variant}
      data-aero-dialog="product"
      aria-labelledby={headingId}
      onClose={onClose}
      onCancel={event => {
        if (pending) event.preventDefault();
      }}
    >
      <header className={styles.heading}>
        <h2 id={headingId}>{title}</h2>

        <Button
          appearance="product"
          tone="quiet"
          disabled={pending}
          onClick={() => dialogRef.current?.close()}
        >
          Cancel
        </Button>
      </header>

      <div className={styles.content}>
        {children}
      </div>
    </dialog>
  );
}
