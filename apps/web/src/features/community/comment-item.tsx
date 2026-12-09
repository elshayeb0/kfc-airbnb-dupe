'use client';

import { useState, type FormEvent, type ReactElement } from 'react';
import type { ApiFieldError } from '../../lib/api';
import { deleteComment, updateComment, type PostComment } from '../../lib/community-api';
import { ErrorMessage, errorMessage, fieldErrors } from '../foundation/error-message';
import { formatDate } from './post-parts';
import { useReturnFocus } from './focus';
import { ReportForm } from './report-form';
import { Textarea } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

export const maximumCommentLength: number = 500;

interface CommentItemProps {
  comment: PostComment;
  /** The signed-in traveller's ID, or null when the reader cannot interact. */
  viewerId: string | null;
  onChanged: (comment: PostComment) => void;
  onDeleted: (id: string) => void;
}

function bodyErrors(error: unknown): string {
  return fieldErrors(error).filter((item: ApiFieldError): boolean => item.field === 'body').map((item: ApiFieldError): string => item.message).join(' ');
}

/** BLG-05/07, GEN-09: own comments can be edited and deleted; other readers' comments can be reported. */
export function CommentItem({ comment, viewerId, onChanged, onDeleted }: CommentItemProps): ReactElement {
  const own: boolean = viewerId !== null && comment.author.id === viewerId;
  const [mode, setMode] = useState<'view' | 'edit' | 'confirmDelete'>('view');
  const [draft, setDraft] = useState<string>(comment.body);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);
  const editId: string = `comment-edit-${comment.id}`;
  const editErrors: string = bodyErrors(error);
  const [editTriggerRef, requestEditTrigger] = useReturnFocus<HTMLButtonElement>(mode);
  const [deleteTriggerRef, requestDeleteTrigger] = useReturnFocus<HTMLButtonElement>(mode);

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      onChanged(await updateComment(comment.id, draft));
      setMode('view');
    } catch (cause: unknown) {
      setError(cause);
    } finally {
      setPending(false);
    }
  }

  async function remove(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await deleteComment(comment.id);
      onDeleted(comment.id);
    } catch (cause: unknown) {
      setError(cause);
      setPending(false);
    }
  }

  return <li className="comment">
    <p className="post-meta"><strong>{comment.author.name}</strong><time dateTime={comment.createdAt}>{formatDate(comment.createdAt)}</time></p>
    {mode === 'edit'
      ? <form className="inline-form" noValidate onSubmit={(event): void => { void save(event); }}>
        <fieldset disabled={pending}>
          <legend className="sr-only">Edit comment</legend>
          <label htmlFor={editId}>Edit your comment</label>
          <Textarea appearance="product" id={editId} autoFocus rows={3} maxLength={maximumCommentLength} value={draft} aria-invalid={editErrors !== ''}
            aria-describedby={editErrors ? `${editId}-error` : undefined} onChange={(event): void => setDraft(event.target.value)} />
          <p className="hint">{draft.length} / {maximumCommentLength}</p>
          {editErrors && <p id={`${editId}-error`} className="notice error" role="alert">{editErrors}</p>}
          {error !== null && editErrors === '' && <ErrorMessage message={errorMessage(error)} />}
          <div className="action-row">
            <Button appearance="product" tone="primary" type="submit">{pending ? 'Saving…' : 'Save comment'}</Button>
            <button type="button" className="secondary" onClick={(): void => { requestEditTrigger(); setMode('view'); setDraft(comment.body); setError(null); }}>Cancel</button>
          </div>
        </fieldset>
      </form>
      : <p className="comment-body">{comment.body}</p>}
    {own && mode === 'view' && <div className="comment-actions">
      <button ref={editTriggerRef} type="button" className="link-button" onClick={(): void => setMode('edit')}>Edit comment</button>
      <button ref={deleteTriggerRef} type="button" className="link-button danger-link" onClick={(): void => setMode('confirmDelete')}>Delete comment</button>
    </div>}
    {own && mode === 'confirmDelete' && <div className="confirm-delete" role="group" aria-label="Confirm deleting your comment">
      <p>Delete your comment? This cannot be undone.</p>
      <div className="action-row">
        <button type="button" className="danger" autoFocus disabled={pending} onClick={(): void => { void remove(); }}>{pending ? 'Deleting…' : 'Delete permanently'}</button>
        <button type="button" className="secondary" disabled={pending} onClick={(): void => { requestDeleteTrigger(); setMode('view'); setError(null); }}>Cancel</button>
      </div>
      {error !== null && <ErrorMessage message={errorMessage(error)} />}
    </div>}
    {!own && viewerId !== null && <div className="comment-actions"><ReportForm targetKind="Comment" targetId={comment.id} /></div>}
  </li>;
}
