'use client';

import { useState, type ReactElement } from 'react';
import { useReturnFocus } from './focus';
import { deletePost } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';

/** BLG-04: two explicit steps before a permanent delete; the API also requires the confirmation. */
export function DeletePostButton({ id, title, onDeleted }: { id: string; title: string; onDeleted: () => void }): ReactElement {
  const [confirming, setConfirming] = useState<boolean>(false);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [triggerRef, requestTrigger] = useReturnFocus<HTMLButtonElement>(confirming);

  async function confirm(): Promise<void> {
    setPending(true);
    setError('');
    try {
      await deletePost(id);
      onDeleted();
    } catch (cause: unknown) {
      setError(errorMessage(cause));
      setPending(false);
    }
  }

  if (!confirming) return <button ref={triggerRef} type="button" className="secondary danger" onClick={(): void => setConfirming(true)}>Delete story</button>;
  return <div className="confirm-delete" role="group" aria-label={`Confirm deleting ${title}`}>
    <p>Delete “{title}” with its likes and comments? This cannot be undone.</p>
    <div className="action-row">
      <button type="button" className="danger" autoFocus disabled={pending} onClick={(): void => { void confirm(); }}>{pending ? 'Deleting…' : 'Delete permanently'}</button>
      <button type="button" className="secondary" disabled={pending} onClick={(): void => { requestTrigger(); setConfirming(false); setError(''); }}>Cancel</button>
    </div>
    <ErrorMessage message={error} />
  </div>;
}
