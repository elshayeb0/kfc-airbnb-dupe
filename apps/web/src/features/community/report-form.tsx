'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useReturnFocus } from './focus';
import { ApiError, type ApiFieldError } from '../../lib/api';
import { reportContent, type ReportTargetKind } from '../../lib/community-api';
import { ErrorMessage, errorMessage, fieldErrors } from '../foundation/error-message';
import { Textarea } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

const maximumReasonLength: number = 1000;

/** GEN-09: report a story or comment once, with a reason; the API decides whether the reader may see it. */
export function ReportForm({ targetKind, targetId }: { targetKind: ReportTargetKind; targetId: string }): ReactElement {
  const id: string = useId();
  const [open, setOpen] = useState<boolean>(false);
  const [reason, setReason] = useState<string>('');
  const [pending, setPending] = useState<boolean>(false);
  const [outcome, setOutcome] = useState<'none' | 'reported' | 'already'>('none');
  const [error, setError] = useState<unknown>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>((): string => crypto.randomUUID());
  const label: string = ({Post: 'Report story', Comment: 'Report comment', Review: 'Report review', Itinerary: 'Report itinerary'})[targetKind];
  const [triggerRef, requestTrigger] = useReturnFocus<HTMLButtonElement>(open);
  const outcomeRef = useRef<HTMLParagraphElement | null>(null);
  // WEB-01: the form disappears after sending, so focus moves to the confirmation that replaces it.
  useEffect((): void => { if (outcome !== 'none') outcomeRef.current?.focus(); }, [outcome]);
  const reasonErrors: string = fieldErrors(error).filter((item: ApiFieldError): boolean => item.field === 'reason').map((item: ApiFieldError): string => item.message).join(' ');

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await reportContent(targetKind, targetId, reason, idempotencyKey);
      setOutcome('reported');
    } catch (cause: unknown) {
      // The API allows one report per reader and item; a second one is a 409, which is not a failure to fix.
      if (cause instanceof ApiError && cause.status === 409) setOutcome('already');
      else setError(cause);
    } finally {
      setPending(false);
    }
  }

  if (outcome === 'reported') return <p ref={outcomeRef} tabIndex={-1} className="notice success" role="status">Reported. Thank you.</p>;
  if (outcome === 'already') return <p ref={outcomeRef} tabIndex={-1} className="notice" role="status">You already reported this.</p>;
  if (!open) return targetKind === 'Review'
    ? <Button ref={triggerRef} type="button" appearance="product" tone="secondary" density="compact" onClick={(): void => setOpen(true)}>{label}</Button>
    : <button ref={triggerRef} type="button" className="link-button report-link" onClick={(): void => setOpen(true)}>{label}</button>;
  return <form className="inline-form" noValidate onSubmit={(event): void => { void submit(event); }} aria-label={label}>
    <fieldset disabled={pending}>
      <legend className="sr-only">{label}</legend>
      <label htmlFor={`${id}-reason`}>Reason</label>
      <Textarea appearance="product" id={`${id}-reason`} autoFocus rows={3} maxLength={maximumReasonLength} value={reason} aria-invalid={reasonErrors !== ''}
        aria-describedby={reasonErrors ? `${id}-reason-error` : undefined} onChange={(event): void => setReason(event.target.value)} />
      {reasonErrors && <p id={`${id}-reason-error`} className="notice error" role="alert">{reasonErrors}</p>}
      {error !== null && reasonErrors === '' && <ErrorMessage message={errorMessage(error)} />}
      <div className="action-row">
        <Button appearance="product" tone="danger" type="submit" className="danger">{pending ? 'Sending…' : 'Send report'}</Button>
        <button type="button" className="secondary" onClick={(): void => { requestTrigger(); setOpen(false); setError(null); setIdempotencyKey(crypto.randomUUID()); }}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}
