'use client';

import type { ReactElement } from 'react';
import type { ContentKind } from '../../lib/moderation-api';
import { AdminGate } from './admin-gate';
import { EvidenceView } from './evidence-view';
import { ReportQueue } from './report-queue';

/** Client entry points: the administrator gate decides before any moderation data loads. */
export function ReportQueueScreen(): ReactElement {
  return <AdminGate><ReportQueue /></AdminGate>;
}

export function EvidenceScreen({ kind, id }: { kind: ContentKind; id: string }): ReactElement {
  return <AdminGate><EvidenceView kind={kind} id={id} /></AdminGate>;
}
