'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { listReference, type ReferenceKind, type ReferencePage } from '../../lib/api';
import { ErrorMessage, errorMessage } from './error-message';

const kinds: readonly ReferenceKind[] = ['countries', 'cities', 'airports', 'attractions', 'currencies'];

export function ReferenceBrowser(): ReactElement {
  const [kind, setKind] = useState<ReferenceKind>('countries');
  const [page, setPage] = useState<number>(1);
  const [data, setData] = useState<ReferencePage | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [attempt, setAttempt] = useState<number>(0);

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function load(): Promise<void> {
      setLoading(true);
      setError('');
      try {
        const result: ReferencePage = await listReference(kind, page, controller.signal);
        if (!controller.signal.aborted) setData(result);
      } catch (cause: unknown) {
        if (!controller.signal.aborted) {
          setData(null);
          setError(errorMessage(cause));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return (): void => controller.abort();
  }, [kind, page, attempt]);

  return <section className="panel reference-panel" aria-labelledby="reference-title">
    <div className="panel-heading"><div><p className="eyebrow">Discover the dataset</p><h2 id="reference-title">A world of starting points</h2></div><span className="badge">Reference data</span></div>
    <p className="muted">Explore the countries, cities and places behind the platform.</p>
    <label htmlFor="reference-kind">Browse by</label>
    <select id="reference-kind" value={kind} onChange={(event): void => { setKind(event.target.value as ReferenceKind); setPage(1); }}>
      {kinds.map((item: ReferenceKind): ReactElement => <option key={item} value={item}>{item.charAt(0).toUpperCase() + item.slice(1)}</option>)}
    </select>
    <div className="reference-results" aria-busy={loading}>
      {loading && <p role="status" className="muted">Loading reference records…</p>}
      <ErrorMessage message={error} />
      {error && <button className="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry reference data</button>}
      {!loading && data && <>
        <p className="result-count" role="status">{data.total} {kind} · Page {data.page}</p>
        {data.items.length === 0 ? <p>No reference records have been seeded.</p> : <ul className="reference-list">
          {data.items.map((item): ReactElement => <li key={item.id}>
            <span className="place-mark" aria-hidden="true">↗</span><div><strong>{item.name}</strong><span className="muted">{[item.countryCode, item.cityId, item.currencyCode, item.timeZone].filter(Boolean).join(' · ') || 'Reference record'}</span></div><code>{item.id}</code>
          </li>)}
        </ul>}
        <nav className="pagination" aria-label="Reference pages">
          <button className="secondary" disabled={page <= 1} onClick={(): void => setPage(page - 1)}>Previous</button>
          <span>Page {data.page} of {Math.max(1, Math.ceil(data.total / data.pageSize))}</span>
          <button className="secondary" disabled={page * data.pageSize >= data.total} onClick={(): void => setPage(page + 1)}>Next</button>
        </nav>
      </>}
    </div>
  </section>;
}
