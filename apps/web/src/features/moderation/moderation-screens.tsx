'use client';

import type { ReactElement } from 'react';
import type { ContentKind } from '../../lib/moderation-api';
import styles from '../booking-browse.module.css';
import { AdminGate } from './admin-gate';
import { EvidenceView } from './evidence-view';
import { ReportQueue } from './report-queue';

/** Client entry points: the administrator gate decides before any moderation data loads. */
export function ReportQueueScreen(): ReactElement {
  return <div className={styles.workspace} data-aero-operational="moderation" data-aero-optics="actions"><AdminGate><ReportQueue /></AdminGate></div>;
}

export function EvidenceScreen({ kind, id }: { kind: ContentKind; id: string }): ReactElement {
  return <div className={styles.workspace} data-aero-operational="moderation" data-aero-optics="actions"><AdminGate><EvidenceView kind={kind} id={id} /></AdminGate></div>;
}
