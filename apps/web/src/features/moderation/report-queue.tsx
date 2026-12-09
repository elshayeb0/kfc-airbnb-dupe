'use client';

import { useEffect, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { listReports, type ModerationReport, type ReportPage, type ReportStatus } from '../../lib/moderation-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { formatDate } from '../community/post-parts';
import styles from '../booking-browse.module.css';
import { clearNotice, readNotice } from './moderation-notice';
import { DirectModerationLookup } from './direct-moderation-lookup';

function ReportRow({ report }: { report: ModerationReport }): ReactElement {
  return <li>
    <div className="card-heading">
      <span className="status-badge">{report.targetKind}</span>
      <span className="muted">Reported {formatDate(report.createdAt)}{report.resolution !== null ? ` · ${report.resolution}` : ''}</span>
    </div>
    <p className="report-reason">{report.reason}</p>
    <Link className="button-link" href={`/admin/moderation/${report.targetKind}/${report.targetId}`}>Review</Link>
  </li>;
}

/** GEN-09/10: the report queue with Open and Resolved tabs, oldest first, ten per page. */
export function ReportQueue(): ReactElement {
  const [status, setStatus] = useState<ReportStatus>('Open');
  const [page, setPage] = useState<number>(1);
  const [data, setData] = useState<ReportPage | null>(null);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [attempt, setAttempt] = useState<number>(0);

  useEffect((): (() => void) => {
    async function show(): Promise<void> {
      const message: string = readNotice();
      if (message !== '') setNotice(message);
    }
    void show();
    return (): void => clearNotice();
  }, []);

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function run(): Promise<void> {
      setError('');
      try {
        const result: ReportPage = await listReports(status, page, controller.signal);
        if (!controller.signal.aborted) setData(result);
      } catch (cause: unknown) {
        if (!controller.signal.aborted) { setData(null); setError(errorMessage(cause)); }
      }
    }
    void run();
    return (): void => controller.abort();
  }, [status, page, attempt]);

  const pages: number = data === null ? 1 : Math.max(1, Math.ceil(data.total / data.pageSize));
  return <section className={`panel ${styles.reportQueue}`} aria-labelledby="moderation-title">
    <header className={styles.header}>
      <h1 id="moderation-title" className="page-title">Moderation</h1>
      <Link className="button-link" href="/admin">Administration</Link>
    </header>
    <DirectModerationLookup />
    {notice && <p className="notice success" role="status">{notice}</p>}
    <div className="action-row" role="group" aria-label="Report status">
      {(['Open', 'Resolved'] as const).map((tab: ReportStatus): ReactElement =>
        <button key={tab} type="button" className={tab === status ? '' : 'secondary'} aria-pressed={tab === status} onClick={(): void => { setStatus(tab); setPage(1); setData(null); }}>{tab}</button>)}
    </div>
    <div className="post-results" aria-busy={data === null && error === ''}>
      {data === null && error === '' && <p role="status" className="muted">Loading reports…</p>}
      <ErrorMessage message={error} />
      {error && <button className="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry</button>}
      {data && <>
        <p className="result-count" role="status">{data.total} {status.toLowerCase()} {data.total === 1 ? 'report' : 'reports'} · Page {data.page} of {pages}</p>
        {data.items.length === 0
          ? <p className="empty-state">{status === 'Open' ? 'No open reports. Nothing needs moderation right now.' : 'No resolved reports yet.'}</p>
          : <ul className="report-queue">{data.items.map((report: ModerationReport): ReactElement => <ReportRow key={report.id} report={report} />)}</ul>}
        {data.total > data.pageSize && <nav className="pagination" aria-label="Report pages">
          <button className="secondary" disabled={page <= 1} onClick={(): void => setPage(page - 1)}>Previous</button>
          <span>Page {data.page} of {pages}</span>
          <button className="secondary" disabled={page >= pages} onClick={(): void => setPage(page + 1)}>Next</button>
        </nav>}
      </>}
    </div>
  </section>;
}
