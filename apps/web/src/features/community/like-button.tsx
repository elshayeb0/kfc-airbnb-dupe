'use client';

import { useState, type ReactElement } from 'react';
import { likePost, unlikePost, type LikeResult } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';

/** BLG-06: the count always comes from the server's answer, never from a local guess. */
export function LikeButton({ postId, liked, onChange }: { postId: string; liked: boolean; onChange: (result: LikeResult) => void }): ReactElement {
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  async function toggle(): Promise<void> {
    // aria-disabled instead of disabled: a disabled button drops keyboard focus to the page.
    if (pending) return;
    setPending(true);
    setError('');
    try {
      onChange(liked ? await unlikePost(postId) : await likePost(postId));
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return <div className="like-control">
    <button type="button" className={`like-button${liked ? ' liked' : ''}`} aria-pressed={liked} aria-disabled={pending} onClick={(): void => { void toggle(); }}>
      <span aria-hidden="true">{liked ? '♥' : '♡'}</span> Like
    </button>
    <ErrorMessage message={error} />
  </div>;
}
