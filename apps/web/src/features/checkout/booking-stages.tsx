import { Check } from 'lucide-react';
import type { ReactElement } from 'react';
import styles from './transaction.module.css';

const bookingStages = [
  { id: 'details', label: 'Trip details' },
  { id: 'review', label: 'Review' },
  { id: 'payment', label: 'Payment' },
] as const;

type BookingStage = (typeof bookingStages)[number]['id'];

export function BookingStages({ current }: { current: BookingStage }): ReactElement {
  const active = bookingStages.findIndex(stage => stage.id === current);
  return <ol className={styles.stages} aria-label="Booking progress">
    {bookingStages.map(({ id, label }, index) => <li key={id}
      aria-current={id === current ? 'step' : undefined} data-complete={index < active}>
      <span className={styles.stageMarker} aria-hidden="true">
        {index < active ? <Check size={15} /> : index + 1}
      </span>
      {label}
      {index < active && <span className="sr-only"> (complete)</span>}
    </li>)}
  </ol>;
}
