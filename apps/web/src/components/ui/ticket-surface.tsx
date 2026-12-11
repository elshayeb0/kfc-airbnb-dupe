import type {
  ComponentProps,
  ReactElement,
  ReactNode
} from 'react';
import styles from './ticket-surface.module.css';

type TicketSurfaceProps =
  Omit<ComponentProps<'article'>, 'children'> & {
    journey: ReactNode;
    stub: ReactNode;
    selected?: boolean;
  };

export function TicketSurface({
  journey,
  stub,
  selected = false,
  className,
  ...props
}: TicketSurfaceProps): ReactElement {
  return (
    <article
      {...props}
      data-aero-ticket=""
      data-aero-material="ticket"
      data-selected={selected}
      className={[styles.root, "aero-optical", className]
        .filter(Boolean).join(' ')}
    >
      <div className={styles.journey} data-aero-ticket-part="journey">{journey}</div>
      <div className={styles.stub} data-aero-ticket-part="stub">{stub}</div>
    </article>
  );
}
