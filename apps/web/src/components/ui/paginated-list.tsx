'use client';

import { useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

export const listPageSize = 10;

function pageCount(total: number): number { return Math.max(1, Math.ceil(total / listPageSize)); }
function clampPage(page: number, total: number): number { return Math.min(Math.max(1, page), pageCount(total)); }

export function ListPages({ label, page, total, change, disabled = false }: {
  label: string; page: number; total: number; change: (page: number) => void; disabled?: boolean;
}): ReactElement | null {
  if (total <= listPageSize) return null;
  return <nav className="pagination" aria-label={label + ' pages'}>
    <button type="button" className="secondary" disabled={disabled || page <= 1} onClick={() => change(page - 1)}>Previous</button>
    <span role="status">Page {page} of {pageCount(total)} · {(page - 1) * listPageSize + 1}–{Math.min(page * listPageSize, total)} of {total}</span>
    <button type="button" className="secondary" disabled={disabled || page >= pageCount(total)} onClick={() => change(page + 1)}>Next</button>
  </nav>;
}

export function useListPage(total: number) {
  const [requested, setPage] = useState(1);
  const page = clampPage(requested, total);
  if (page !== requested) setPage(page);
  return [page, setPage] as const;
}

/** Slice presentation only; callers retain complete data for totals and operations. */
export function PaginatedList<T>({ items, label, children }: {
  items: readonly T[]; label: string; children: (visible: readonly T[], firstIndex: number) => ReactNode;
}): ReactElement {
  const [page, setPage] = useListPage(items.length);
  const first = (page - 1) * listPageSize;
  return <>{children(items.slice(first, first + listPageSize), first)}
    <ListPages label={label} page={page} total={items.length} change={setPage} /></>;
}

/** Keep all editable controls mounted, successful in FormData, and natively
 * validatable. Hide only off-page presentation; never disable off-page rows. */
export function PaginatedFields<T>({ items, label, errorIndex, children, rowKey }: {
  items: readonly T[]; label: string; errorIndex: number | null;
  children: (item: T, index: number) => ReactNode; rowKey: (item: T, index: number) => string | number;
}): ReactElement {
  const [state, setState] = useState({ page: 1, count: items.length, errorIndex: null as number | null });
  let page = clampPage(state.page, items.length);
  if (state.count !== items.length || state.errorIndex !== errorIndex) {
    if (items.length > state.count) page = pageCount(items.length);
    if (errorIndex !== null && errorIndex !== state.errorIndex) page = clampPage(Math.floor(errorIndex / listPageSize) + 1, items.length);
    setState({ page, count: items.length, errorIndex });
  }
  function change(next: number): void { setState(current => ({ ...current, page: clampPage(next, items.length) })); }
  function invalid(event: FormEvent<HTMLDivElement>, index: number): void {
    const control = event.target;
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) return;
    const targetPage = Math.floor(index / listPageSize) + 1;
    if (targetPage === page) return;
    const first = control.form?.querySelector('input:invalid, select:invalid, textarea:invalid');
    if (first === control) {
      // Reveal the first invalid control before the browser tries to focus it.
      flushSync(() => change(targetPage));
    } else {
      // Native validation still blocks submission; suppress focus on other hidden invalid controls.
      event.preventDefault();
    }
  }
  return <>{items.map((item, index) => {
    const visible = Math.floor(index / listPageSize) + 1 === page;
    return <div key={rowKey(item, index)} hidden={!visible} style={{ display: visible ? 'contents' : 'none' }}
      onInvalidCapture={event => invalid(event, index)}>{children(item, index)}</div>;
  })}<ListPages label={label} page={page} total={items.length} change={change} /></>;
}
