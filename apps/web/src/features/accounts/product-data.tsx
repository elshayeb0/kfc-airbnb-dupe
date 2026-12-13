'use client';

import { ValidationScope, useScopedValidation, associateFailure } from '../foundation/validation-scope';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ApiError, listReference, type ApiFieldError, type ReferenceItem, type ReferenceKind } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/form-controls';
import { getJson, withSession } from '../../lib/community-api';
import { FieldErrorMessage, fieldMessage } from '../foundation/error-message';

export function useProductValidation(errors: readonly ApiFieldError[]) {
  const id = useId();
  const message = (field: string): string => fieldMessage(errors, field);

  return {
    message,
    control: (field: string) => ({
      'aria-invalid': Boolean(message(field)) || undefined,
      'aria-describedby': message(field) ? `${id}-${field}` : undefined
    }),
    notice: (field: string) => (
      <FieldErrorMessage id={`${id}-${field}`} errors={errors} field={field} />
    )
  };
}

export function explain(error: unknown, inlineFields: readonly string[] = []): string {
  if (error instanceof ApiError) return [error.message, ...error.fieldErrors.filter(item => !inlineFields.includes(item.field)).map(item => item.field + ' — ' + item.message), ...error.details, error.requestId && 'Request ' + error.requestId].filter(Boolean).join(' ');
  return error instanceof Error ? error.message : 'The request failed. Try again.';
}
type Resource<T> = { phase: 'loading' } | { phase: 'error'; message: string; fields: readonly ApiFieldError[] } | { phase: 'ready'; data: T };
export function useProductRead<T>(path: string | null, revision: number, fieldsByCode?: Readonly<Record<string, string>>): Resource<T> {
  const [result, setResult] = useState<{ path: string; revision: number; result: Resource<T> } | null>(null);
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    void withSession(() => getJson(path, controller.signal)).then(
      value => { if (!controller.signal.aborted) setResult({ path, revision, result: { phase: 'ready', data: value as T } }); },
      (cause: unknown) => { if (!controller.signal.aborted) { const failure = associateFailure(cause, fieldsByCode ?? {}); setResult({ path, revision, result: { phase: 'error', message: explain(failure), fields: failure instanceof ApiError ? failure.fieldErrors : [] } }); } }
    );
    return () => controller.abort();
  }, [path, revision, fieldsByCode]);
  return result?.path === path && result.revision === revision ? result.result : { phase: 'loading' };
}
export function Loading({ state }: { state: Exclude<Resource<never>, { phase: 'ready' }> }): ReactElement {
  return state.phase === 'error' ? <p className="notice error" role="alert">{state.message}</p> : <p className="muted" role="status">Loading…</p>;
}
export function Pager({ page, total, size, change }: { page: number; total: number; size: number; change: (page: number) => void }): ReactElement | null {
  const count = Math.max(1, Math.ceil(total / size));
  if (count === 1 && page === 1) return null;
  return <div className="pagination"><Button appearance="product" tone="secondary" disabled={page < 2} onClick={() => change(page - 1)}>Previous</Button>
    <span>Page {page} of {count}</span><Button appearance="product" tone="secondary" disabled={page >= count} onClick={() => change(page + 1)}>Next</Button></div>;
}
export function formText(data: FormData, name: string): string { return String(data.get(name) ?? '').trim(); }
/** Keep the key for an unchanged request after a dropped response, and issue a new one after an edit. */
interface FieldFeedback {
  names: readonly string[];
  render: (errors: readonly ApiFieldError[]) => ReactNode;
}
export function ActionForm({ children, submit, label, busyLabel, tone, onPendingChange, fieldFeedback, noValidate }: {
  children?: ReactNode; submit: (data: FormData, key: string) => Promise<string | void>; label: string; busyLabel?: string;
  tone?: 'primary' | 'secondary' | 'quiet' | 'danger'; onPendingChange?: (pending: boolean) => void;
  fieldFeedback?: FieldFeedback; noValidate?: boolean;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<readonly ApiFieldError[]>([]);
  const pending = useRef(false);
  const requestKey = useRef<string | null>(null);
  async function attempt(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (pending.current) return;
    const data = new FormData(e.currentTarget);
    pending.current = true;
    setBusy(true); onPendingChange?.(true); setMessage(''); setError(''); setErrors([]);
    requestKey.current ??= crypto.randomUUID();
    try { const result = await submit(data, requestKey.current); requestKey.current = null; setMessage(result ?? ''); }
    catch (cause: unknown) {
      setErrors(cause instanceof ApiError ? cause.fieldErrors : []);
      setError(explain(cause, fieldFeedback?.names));
    }
    finally { pending.current = false; setBusy(false); onPendingChange?.(false); }
  }
  function edited(): void { requestKey.current = null; setMessage(''); setError(''); setErrors([]); }
  return <form noValidate={noValidate} onSubmit={attempt} onChange={edited} onClick={event => {
    if (event.target instanceof Element && event.target.closest('[data-validation-edit]')) edited();
  }}>
    <fieldset disabled={busy}>{fieldFeedback?.render(errors)}<ValidationScope errors={fieldFeedback ? [] : errors}>{children}</ValidationScope><Button appearance="product" tone={tone} type="submit" loading={busy}>{busy ? busyLabel ?? 'Working…' : label}</Button></fieldset>
    {message && <p className="notice success" role="status">{message}</p>}{error && <p className="notice error" role="alert">{error}</p>}
  </form>;
}
export function ReferenceSelect({ kind, label, name, initial, required, validationMessage, optical = false }: {
  kind: ReferenceKind; label: string; name: string; initial: string;
  required: boolean; validationMessage?: string; optical?: boolean;
}): ReactElement {
  const validationId = useId();
  const feedback = useScopedValidation(name);
  const validation = validationMessage ?? feedback.message;
  const [items, setItems] = useState<ReferenceItem[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load(): Promise<void> {
      const all: ReferenceItem[] = [];
      let page = 1;
      for (;;) {
        const batch = await listReference(kind, page, controller.signal);
        all.push(...batch.items);
        if (page * batch.pageSize >= batch.total) break;
        page++;
      }
      if (!controller.signal.aborted) setItems(all);
    }
    void load().catch((cause: unknown) => { if (!controller.signal.aborted) setError(explain(cause)); });
    return () => controller.abort();
  }, [kind]);
  return <label>{label}<Select appearance="product"
    className={optical ? 'aero-optical-select' : undefined}
    key={items.length + ':' + initial} name={name} required={required} defaultValue={initial}
    aria-invalid={Boolean(validation) || undefined}
    aria-describedby={validation ? validationId : undefined}>
    <option value="">Select {label.toLowerCase()}</option>{items.map(item => <option key={item.id} value={item.id}>{optical ? item.name : `${item.name} · ${item.id}`}</option>)}
  </Select>{validation && <span id={validationId} role="alert" className="notice error">{validation}</span>}{error && <span role="alert" className="notice error">{error}</span>}</label>;
}
