'use client';

import { ListPages, listPageSize } from '../../components/ui/paginated-list';

import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import Link from 'next/link';
import type { ApiFieldError } from '../../lib/api';
import { createComment, listComments, type CommentPage, type PostComment } from '../../lib/community-api';
import { ErrorMessage, errorMessage, fieldErrors } from '../foundation/error-message';
import { CommentItem, maximumCommentLength } from './comment-item';
import { Textarea } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

export type CommentAccess =
  | { readonly kind: 'interactive'; readonly viewerId: string }
  | { readonly kind: 'signInPrompt' }
  | { readonly kind: 'readOnly' };

interface CommentSectionProps {
  postId: string;
  firstPage: CommentPage;
  access: CommentAccess;
  onTotal: (total: number) => void;
}

/** BLG-05/07: visible comments oldest first with ten-row pages, a new-comment form and own-comment management. */
export function CommentSection({ postId, firstPage, access, onTotal }: CommentSectionProps): ReactElement {
  const [items, setItems] = useState<PostComment[]>(firstPage.items);
  const [page, setPage] = useState<number>(firstPage.page);
  const requestSequence = useRef(0);
  const [total, setTotal] = useState<number>(firstPage.total);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>('');
  const [text, setText] = useState<string>('');
  const [posting, setPosting] = useState<boolean>(false);
  const [postError, setPostError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string>('');
  const [idempotencyKey, setIdempotencyKey] = useState<string>((): string => crypto.randomUUID());
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const viewerId: string | null = access.kind === 'interactive' ? access.viewerId : null;
  const bodyErrors: string = fieldErrors(postError).filter((item: ApiFieldError): boolean => item.field === 'body').map((item: ApiFieldError): string => item.message).join(' ');

  function changeTotal(next: number): void {
    setTotal(next);
    onTotal(next);
  }

  /** Offset deletion can shrink the final page; fetch its last valid replacement. */
  async function showPage(requested: number): Promise<void> {
    const sequence = ++requestSequence.current;
    setLoadingMore(true);
    setLoadError('');
    try {
      let result = await listComments(postId, requested, new AbortController().signal);
      const last = Math.max(1, Math.ceil(result.total / listPageSize));
      if (requested > last) result = await listComments(postId, last, new AbortController().signal);
      if (sequence !== requestSequence.current) return;
      setItems(result.items);
      setPage(result.page);
      changeTotal(result.total);
    } catch (cause: unknown) {
      if (sequence === requestSequence.current) setLoadError(errorMessage(cause));
    } finally {
      if (sequence === requestSequence.current) setLoadingMore(false);
    }
  }

  async function post(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setPosting(true);
    setPostError(null);
    setNotice('');
    try {
      const created: PostComment = await createComment(postId, text, idempotencyKey);
      if (page === Math.max(1, Math.ceil(total / listPageSize)) && items.length < listPageSize) {
        setItems(current => [...current, created]);
        changeTotal(total + 1);
      } else {
        setNotice('Your comment was added at the end of the discussion.');
        changeTotal(total + 1);
        await showPage(Math.max(1, Math.ceil((total + 1) / listPageSize)));
      }
      setText('');
      setIdempotencyKey(crypto.randomUUID());
    } catch (cause: unknown) {
      setPostError(cause);
    } finally {
      setPosting(false);
    }
  }

  return <section className="comments" aria-labelledby="comments-title">
    <h2 id="comments-title" ref={headingRef} tabIndex={-1}>Comments</h2>
    {total === 0 && <p className="muted">No comments yet.</p>}
    {items.length > 0 && <ol className="comment-list">
      {items.map((comment: PostComment): ReactElement => <CommentItem key={comment.id} comment={comment} viewerId={viewerId}
        onChanged={(next: PostComment): void => setItems(current => current.map((item: PostComment): PostComment => item.id === next.id ? next : item))}
        onDeleted={(id: string): void => { setItems(current => current.filter((item: PostComment): boolean => item.id !== id)); changeTotal(Math.max(0, total - 1)); headingRef.current?.focus(); void showPage(page); }} />)}
    </ol>}
    {loadError === '' && <ListPages label="Comments" page={page} total={total} disabled={loadingMore || posting} change={next => { headingRef.current?.focus(); void showPage(next); }} />}
    <ErrorMessage message={loadError} />
    {loadError && <button type="button" className="secondary" onClick={(): void => { void showPage(page); }}>Reload comments</button>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {access.kind === 'interactive' && <form className="inline-form comment-form" noValidate onSubmit={(event): void => { void post(event); }}>
      <fieldset disabled={posting || loadingMore}>
        <legend className="sr-only">Add a comment</legend>
        <label htmlFor="comment-body">Your comment</label>
        <Textarea appearance="product" id="comment-body" rows={3} maxLength={maximumCommentLength} value={text} aria-invalid={bodyErrors !== ''}
          aria-describedby={bodyErrors ? 'comment-body-error' : 'comment-body-count'} onChange={(event): void => setText(event.target.value)} />
        <p id="comment-body-count" className="hint">{text.length} / {maximumCommentLength}</p>
        {bodyErrors && <p id="comment-body-error" className="notice error" role="alert">{bodyErrors}</p>}
        {postError !== null && bodyErrors === '' && <ErrorMessage message={errorMessage(postError)} />}
        <Button appearance="product" tone="primary" type="submit">{posting ? 'Posting…' : 'Post comment'}</Button>
      </fieldset>
    </form>}
    {access.kind === 'signInPrompt' && <p className="muted"><Link href={'/account?returnTo=' + encodeURIComponent(`/posts/${postId}`)}>Sign in</Link> to like, comment or report.</p>}
  </section>;
}
