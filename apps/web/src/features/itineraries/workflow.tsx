'use client';

import { ValidationScope } from '../foundation/validation-scope';

import Link from 'next/link';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/form-controls';
import { Trash2 } from 'lucide-react';
import { ProductDialog } from '../../components/ui/product-dialog';
import { useEffect, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ApiError, type ApiFieldError } from '../../lib/api';
import { getJson, withSession } from '../../lib/community-api';
import { save, type Page } from '../../lib/planner-api';
import { useActor } from '../community/use-actor';

function includesField(names: readonly string[], field: string): boolean {
  return names.some((name): boolean => field === name || field.startsWith(`${name}.`));
}

function summarizeFailure(cause: unknown, inlineFields: readonly string[]): string {
  if (cause instanceof ApiError) {
    const otherErrors: string[] = cause.fieldErrors
      .filter((item): boolean => !includesField(inlineFields, item.field))
      .map((item): string => item.message);
    return [cause.message, ...otherErrors, ...cause.details, cause.requestId && `Request ${cause.requestId}`].filter(Boolean).join(' ');
  }
  return cause instanceof Error ? cause.message : 'The request failed. Please try again.';
}

export function requestMessage(cause: unknown): string {
  return summarizeFailure(cause, []);
}

/** Keep API reads cancellable on navigation and expose resource-specific errors without losing the surrounding planner. */
export function Resource<T>({ path, revision, children, renderError, onFailure }: {
  path: string; revision: number; children: (data: T) => ReactNode; renderError?: (cause: unknown) => ReactNode; onFailure?: (cause: unknown) => void;
}): ReactElement {
  const [state, setState] = useState<{ path: string; data: T } | null>(null);
  const [error, setError] = useState<{ path: string; cause: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    withSession(() => getJson(path, controller.signal)).then(data => {
      if (!controller.signal.aborted) { setState({ path, data: data as T }); setError(null); }
    }, (cause: unknown) => {
      if (!controller.signal.aborted) { setError({ path, cause }); onFailure?.(cause); }
    });
    return () => controller.abort();
  }, [attempt, path, revision, onFailure]);
  if (error?.path === path) return <div>{renderError ? renderError(error.cause) : <p role="alert" className="notice error">{requestMessage(error.cause)}</p>}<button className="secondary" onClick={() => setAttempt(value => value + 1)}>Retry loading</button></div>;
  if (state?.path !== path) return <p role="status" className="muted">Loading…</p>;
  return <>{children(state.data)}</>;
}

export function Paged<T>({ path, revision, name, empty, children, onFailure }: { path: string; revision: number; name: string; empty: string; children: (item: T) => ReactNode; onFailure?: (cause: unknown) => void }): ReactElement {
  const [page, setPage] = useState(1);
  const results = useRef<HTMLDivElement>(null);
  function showPage(next: number): void {
    results.current?.focus();
    setPage(next);
  }
  return <div ref={results} role="group" aria-label={`${name} results`} tabIndex={-1}><Resource<Page<T>> path={`${path}${path.includes('?') ? '&' : '?'}page=${page}`} revision={revision} onFailure={onFailure}>{result => <>
    {result.items.length > 0 ? <ul className="planner-rows">{result.items.map(children)}</ul> : <p className="empty-state">{empty}</p>}
    {(result.total > result.pageSize || page > 1) && <nav aria-label={`${name} pages`} className="pagination">
      <button type="button" className="secondary" disabled={page === 1} onClick={() => showPage(page - 1)}>Previous</button>
      <span role="status">Page {page} of {Math.max(1, Math.ceil(result.total / result.pageSize))}</span>
      <button type="button" className="secondary" disabled={page * result.pageSize >= result.total} onClick={() => showPage(page + 1)}>Next</button>
    </nav>}
  </>}</Resource></div>;
}

interface FieldFeedback {
  names: readonly string[];
  render: (errors: readonly ApiFieldError[]) => ReactNode;
}

/** A form owns its request key until acknowledged. Unknown outcomes keep the same key for a deliberate retry. */
export function ActionForm({
  label, action, children, done, disabled,
  fieldFeedback, onPendingChange,
  appearance = 'legacy', tone = 'primary'
}: {
  label: string; action: (fields: FormData, key: string) => Promise<unknown>; children?: ReactNode; done?: () => void; disabled?: boolean;
  fieldFeedback?: FieldFeedback;
  onPendingChange?: (pending: boolean) => void;
  appearance?: 'legacy' | 'product';
  tone?: 'primary' | 'secondary' | 'danger' | 'quiet';
}): ReactElement {
  const requestKey = useRef<string | null>(null);
  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState<{ summary: string; fields: readonly ApiFieldError[] } | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (working.current || disabled) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    working.current = true; setPending(true); onPendingChange?.(true); setMessage(''); setFailure(null);
    requestKey.current ??= crypto.randomUUID();
    try {
      await action(data, requestKey.current);
      requestKey.current = null;
      form.reset(); setMessage('Saved.'); done?.();
    } catch (cause: unknown) {
      setFailure({
        summary: summarizeFailure(cause, fieldFeedback?.names ?? []),
        fields: cause instanceof ApiError ? cause.fieldErrors : []
      });
    }
    finally { working.current = false; setPending(false); onPendingChange?.(false); }
  }
  return <form aria-label={label} onSubmit={submit} onChange={() => { setFailure(null); setMessage(''); }} className="planner-form"><fieldset disabled={pending || disabled}>
    {fieldFeedback?.render(failure?.fields ?? [])}<ValidationScope errors={fieldFeedback ? [] : failure?.fields ?? []}>{children}</ValidationScope>{appearance === 'product' ? (
      <Button
        appearance="product"
        type="submit"
        tone={tone}
        loading={pending}
        disabled={disabled}
      >
        {pending ? 'Working…' : label}
      </Button>
    ) : (
      <button type="submit">{pending ? 'Working…' : label}</button>
    )}
  </fieldset>{failure?.summary && <p role="alert" className="notice error">{failure.summary}</p>}{message && <p role="status" className="notice success">{message}</p>}</form>;
}

export function Remove({
  path, label, description, done, summaryContent,
  appearance = 'legacy'
}: {
  path: string;
  label: string;
  description: string;
  done: () => void;
  summaryContent?: ReactNode;
  appearance?: 'legacy' | 'product';
}): ReactElement {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const completed = useRef(false);
  const [pending, setPending] = useState(false);

  const product = appearance === 'product' && !summaryContent;

  function finish(): void {
    if (product) {
      completed.current = true;
      dialogRef.current?.close();
    }

    done();
  }

  const confirmation = (
    <ActionForm
      label={label}
      appearance={appearance}
      tone="danger"
      action={() => save('DELETE', path, { confirmed: true })}
      onPendingChange={product ? setPending : undefined}
      done={finish}
    >
      <label className="planner-check">
        <Checkbox appearance={appearance} required />
        {description}
      </label>
    </ActionForm>
  );

  if (product) {
    return (
      <>
        <Button
          ref={triggerRef}
          appearance="product"
          tone="danger"
          data-aero-remove-trigger=""
          aria-haspopup="dialog"
          onClick={() => {
            completed.current = false;
            const dialog = dialogRef.current;

            if (dialog && !dialog.open) {
              dialog.querySelector('form')?.reset();
              dialog.showModal();
            }
          }}
        >
          <Trash2 aria-hidden="true" />
          {label}
        </Button>

        <ProductDialog
          dialogRef={dialogRef}
          title={label}
          pending={pending}
          onClose={() => {
            if (!completed.current) triggerRef.current?.focus();
          }}
        >
          {confirmation}
        </ProductDialog>
      </>
    );
  }

  return (
    <details className="planner-fold">
      <summary title={summaryContent ? label : undefined}>
        {summaryContent ?? label}
      </summary>
      {confirmation}
    </details>
  );
}

export function TravelerGate({ children }: { children: ReactNode }): ReactElement {
  const state = useActor();
  if (state.kind === 'checking') return <p role="status">Checking your session…</p>;
  if (state.kind === 'failed') return <p role="alert" className="notice error">{state.message}</p>;
  if (state.kind === 'signedOut') return <section className="panel"><h2>Sign in to plan your trip</h2><Link className="hero-link" href={'/account?' + new URLSearchParams({ returnTo: window.location.pathname + window.location.search })}>Sign in or register</Link></section>;
  if (state.actor.role !== 'RegisteredUser' || state.actor.mustChangePassword || state.actor.status !== 'Active') return <p className="notice">An active traveler account is required to manage itineraries.</p>;
  return <>{children}</>;
}
