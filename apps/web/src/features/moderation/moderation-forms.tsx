'use client';

import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/form-controls';

import { useId, useState, type ReactElement } from 'react';
import type { ApiFieldError } from '../../lib/api';
import { resolveReport, type ModerationReport, type Resolution } from '../../lib/moderation-api';
import { ErrorMessage, errorMessage, fieldErrors } from '../foundation/error-message';
import { useReturnFocus } from '../community/focus';
import { formatDate } from '../community/post-parts';

const maximumReasonLength: number = 250;

function reasonErrors(error: unknown): string {
  return fieldErrors(error).filter((item: ApiFieldError): boolean => item.field === 'reason').map((item: ApiFieldError): string => item.message).join(' ');
}

interface ReasonFieldProps {
  label: string;
  value: string;
  error: unknown;
  onChange: (value: string) => void;
}

/** GEN-10: every moderation action records a plain-text reason of at most 250 characters in the audit log. */
function ReasonField({ label, value, error, onChange }: ReasonFieldProps): ReactElement {
  const id: string = useId();
  const message: string = reasonErrors(error);
  return <>
    <label htmlFor={id}>{label}</label>
    <Input appearance="product" id={id} value={value} maxLength={maximumReasonLength} aria-invalid={message !== ''} aria-describedby={message ? `${id}-error` : `${id}-hint`} onChange={(event): void => onChange(event.target.value)} />
    {message ? <p id={`${id}-error`} className="notice error" role="alert">{message}</p> : <p id={`${id}-hint`} className="hint">Recorded in the audit log. Up to {maximumReasonLength} characters.</p>}
  </>;
}

/** GEN-10: hiding and deleting need a second click; dismissing does not change the content. */
export function ReportResolution({ report, resolutions, onResolved, hidden = false }: { report: ModerationReport; resolutions: readonly Resolution[]; onResolved: (resolution: Resolution) => void; hidden?: boolean }): ReactElement {
  const [reason, setReason] = useState<string>('');
  const [confirming, setConfirming] = useState<Resolution | null>(null);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);
  const [current, setCurrent] = useState<ModerationReport>(report);
  const [hideTriggerRef, requestHideTrigger] = useReturnFocus<HTMLButtonElement>(confirming);
  const [deleteTriggerRef, requestDeleteTrigger] = useReturnFocus<HTMLButtonElement>(confirming);

  async function resolve(resolution: Resolution): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const resolved: ModerationReport = await resolveReport(current.id, resolution, reason);
      setCurrent(resolved);
      setConfirming(null);
      onResolved(resolution);
    } catch (cause: unknown) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  return <li className="evidence-report" hidden={hidden} style={hidden ? { display: 'none' } : undefined}>
    <p className="post-meta"><span>Reported {formatDate(current.createdAt)}</span><span>{current.status}</span></p>
    <p className="report-reason">{current.reason}</p>
    {current.status === 'Resolved'
      ? <p className="notice success">Resolved: {current.resolution}</p>
      : <div className="inline-form">
        <fieldset disabled={pending}>
          <legend className="sr-only">Resolve this report</legend>
          <ReasonField label="Resolution reason" value={reason} error={error} onChange={value => { setReason(value); setError(null); }} />
          {error !== null && reasonErrors(error) === '' && <ErrorMessage message={errorMessage(error)} />}
          {confirming === null
            ? <div className="action-row">
              <Button appearance="product" type="button" tone="secondary" onClick={(): void => { void resolve('Dismissed'); }}>Dismiss</Button>
              {resolutions.includes('Hidden') && <Button appearance="product" ref={hideTriggerRef} type="button" tone="danger" onClick={(): void => setConfirming('Hidden')}>Hide content</Button>}
              {resolutions.includes('Deleted') && <Button appearance="product" ref={deleteTriggerRef} type="button" tone="danger" onClick={(): void => setConfirming('Deleted')}>Delete content</Button>}
            </div>
            : <div className="confirm-delete" role="group" aria-label="Confirm the resolution">
              <p>{confirming === 'Hidden' ? 'Hide this content from everyone except its author and administrators? There is no unhide.' : 'Delete this content permanently? This cannot be undone.'}</p>
              <div className="action-row">
                <Button appearance="product" type="button" tone="danger" autoFocus onClick={(): void => { void resolve(confirming); }}>{confirming === 'Hidden' ? 'Yes, hide content' : 'Yes, delete content'}</Button>
                <Button appearance="product" type="button" tone="secondary" onClick={(): void => { if (confirming === 'Hidden') requestHideTrigger(); else requestDeleteTrigger(); setConfirming(null); }}>Cancel</Button>
              </div>
            </div>}
        </fieldset>
      </div>}
  </li>;
}

interface ContentActionsProps {
  hidden: boolean;
  onHide: (reason: string) => Promise<void>;
  onDelete: (reason: string) => Promise<void>;
}

/** GEN-10: direct hide and delete, even when nothing was reported, each behind a confirmation. */
export function ContentActions({ hidden, onHide, onDelete }: ContentActionsProps): ReactElement {
  const [reason, setReason] = useState<string>('');
  const [confirming, setConfirming] = useState<'hide' | 'delete' | null>(null);
  const [hideTriggerRef, requestHideTrigger] = useReturnFocus<HTMLButtonElement>(confirming);
  const [deleteTriggerRef, requestDeleteTrigger] = useReturnFocus<HTMLButtonElement>(confirming);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);

  async function run(action: (reason: string) => Promise<void>): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await action(reason);
      setConfirming(null);
    } catch (cause: unknown) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  return <section className="content-actions inline-form" aria-labelledby="content-actions-title">
    <h2 id="content-actions-title">Moderate directly</h2>
    <fieldset disabled={pending}>
      <legend className="sr-only">Moderate this content directly</legend>
      <ReasonField label="Reason" value={reason} error={error} onChange={value => { setReason(value); setError(null); }} />
      {error !== null && reasonErrors(error) === '' && <ErrorMessage message={errorMessage(error)} />}
      {confirming === null
        ? <div className="action-row">
          {!hidden && <Button appearance="product" ref={hideTriggerRef} type="button" tone="danger" onClick={(): void => setConfirming('hide')}>Hide</Button>}
          <Button appearance="product" ref={deleteTriggerRef} type="button" tone="danger" onClick={(): void => setConfirming('delete')}>Delete permanently</Button>
        </div>
        : <div className="confirm-delete" role="group" aria-label="Confirm the moderation action">
          <p>{confirming === 'hide' ? 'Hide this content from public view? There is no unhide.' : 'Delete this content permanently? Reports are kept. This cannot be undone.'}</p>
          <div className="action-row">
            <Button appearance="product" type="button" tone="danger" autoFocus onClick={(): void => { void run(confirming === 'hide' ? onHide : onDelete); }}>{confirming === 'hide' ? 'Yes, hide' : 'Yes, delete permanently'}</Button>
            <Button appearance="product" type="button" tone="secondary" onClick={(): void => { if (confirming === 'hide') requestHideTrigger(); else requestDeleteTrigger(); setConfirming(null); }}>Cancel</Button>
          </div>
        </div>}
    </fieldset>
  </section>;
}
