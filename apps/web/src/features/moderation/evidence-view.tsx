'use client';

import { Button } from '../../components/ui/button';
import { TransactionHeading } from '../../components/ui/product-workflow';

import { ListPages, listPageSize, useListPage } from '../../components/ui/paginated-list';

import { useEffect, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ApiError } from '../../lib/api';
import {
  deleteContent, listTargetReports, getEvidence, hideContent,
  type ContentKind, type ModerationEvidence, type ModerationReport, type Resolution,
} from '../../lib/moderation-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { leaveNotice } from './moderation-notice';
import { ContentActions, ReportResolution } from './moderation-forms';
import { ImageGallery } from '../community/image-gallery';

type EvidenceState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'missing'; readonly reports: readonly ModerationReport[] }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly evidence: ModerationEvidence; readonly reports: readonly ModerationReport[] };

const deletedNotice: string = 'Deleted. Its reports were resolved.';

/** Retain per-report drafts and local resolution state while displaying ten rows. */
function ReportPages({ reports, resolutions, onResolved }: {
  reports: readonly ModerationReport[]; resolutions: readonly Resolution[]; onResolved: (resolution: Resolution) => void;
}): ReactElement {
  const [page, setPage] = useListPage(reports.length);
  return <><ol className="comment-list" start={(page - 1) * listPageSize + 1}>{reports.map((report, index) =>
    <ReportResolution key={report.id + '-' + report.status} report={report} resolutions={resolutions} onResolved={onResolved}
      hidden={Math.floor(index / listPageSize) + 1 !== page} />)}</ol>
    <ListPages label="Target reports" page={page} total={reports.length} change={setPage} /></>;
}

/** GEN-10: owning-domain evidence and preserved reports, including reports on deleted targets. */
export function EvidenceView({ kind, id }: { kind: ContentKind; id: string }): ReactElement {
  const router = useRouter();
  const [state, setState] = useState<EvidenceState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState<number>(0);

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function run(): Promise<void> {
      setState({ kind: 'loading' });
      try {
        const reports: ModerationReport[] = await listTargetReports(kind, id, controller.signal);
        const evidence: ModerationEvidence | null = await getEvidence(kind, id, controller.signal).catch((cause: unknown): null => {
          if (cause instanceof ApiError && cause.status === 404) return null;
          throw cause;
        });
        if (!controller.signal.aborted) setState(evidence === null ? { kind: 'missing', reports } : { kind: 'ready', evidence, reports });
      } catch (cause: unknown) {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && (cause.status === 404 || cause.status === 400)) setState({ kind: 'notFound' });
        else setState({ kind: 'failed', message: errorMessage(cause) });
      }
    }
    void run();
    return (): void => controller.abort();
  }, [kind, id, attempt]);

  const back: ReactElement = <Link className="back-link" href="/admin/moderation">← Report queue</Link>;
  if (state.kind === 'loading') return <section className="panel"><p role="status" className="muted">Loading evidence…</p></section>;
  if (state.kind === 'missing') return <section className="panel">
    {back}<h1 className="page-title">Content not found</h1>
    <p className="muted">The content is unavailable. Its preserved reports can still be reviewed and dismissed.</p>
    <ReportPages reports={state.reports} resolutions={['Dismissed']} onResolved={() => setAttempt(value => value + 1)} />
  </section>;
  if (state.kind === 'notFound') return <section className="panel">{back}<h1 className="page-title">Content not found</h1><p className="muted">It may already have been deleted. Its reports stay in the queue history.</p></section>;
  if (state.kind === 'failed') return <section className="panel">{back}<ErrorMessage message={state.message} /><Button appearance="product" tone="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry</Button></section>;

  const { evidence, reports } = state;
  const afterResolution = (resolution: Resolution): void => {
    if (resolution === 'Deleted') { leaveNotice(deletedNotice); router.push('/admin/moderation'); }
    // Hiding also resolves the item's other open reports on the server, so the page reloads them.
    else if (resolution === 'Hidden') setAttempt(attempt + 1);
  };

  return <article className="panel post-detail" aria-labelledby="evidence-title">
    <TransactionHeading ancestors={[
      {label:"Administration",href:"/admin"},
      {label:"Report queue",href:"/admin/moderation"}
    ]} current="Evidence" title={evidence.targetKind + " evidence"}
      headingProps={{id:"evidence-title"}}
      action={<span className={`status-badge status-${evidence.moderationState === 'Hidden' ? 'hidden' : 'published'}`}>{evidence.moderationState}</span>} />
    <p className="post-meta"><span>By {evidence.author.name}</span><span>{reports.length} {reports.length === 1 ? 'report' : 'reports'}</span></p>
    <blockquote className="evidence-text">{evidence.plainText}</blockquote>
    <ImageGallery images={evidence.media} label="Evidence" />
    <section aria-labelledby="evidence-reports-title">
      <h2 id="evidence-reports-title">Reports</h2>
      {reports.length === 0
        ? <p className="muted">No reports. You can still moderate this content directly.</p>
        : <ReportPages reports={reports} resolutions={['Dismissed', 'Hidden', 'Deleted']} onResolved={afterResolution} />}
    </section>
    <ContentActions
      hidden={evidence.moderationState === 'Hidden'}
      onHide={async (reason: string): Promise<void> => { await hideContent(evidence.targetKind, evidence.targetId, reason); setAttempt(attempt + 1); }}
      onDelete={async (reason: string): Promise<void> => { await deleteContent(evidence.targetKind, evidence.targetId, reason); leaveNotice(deletedNotice); router.push('/admin/moderation'); }} />
  </article>;
}
