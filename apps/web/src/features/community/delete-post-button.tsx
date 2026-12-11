'use client';

import { useRef, useState, type ReactElement } from 'react';
import { Button } from '../../components/ui/button';
import { ProductDialog } from '../../components/ui/product-dialog';
import { deletePost } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';

/** BLG-04: two explicit steps before a permanent delete; the API also requires the confirmation. */
export function DeletePostButton({ id, title, onDeleted }: { id: string; title: string; onDeleted: () => void }): ReactElement {
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  async function confirm(): Promise<void> {
    setPending(true);
    setError('');
    try {
      await deletePost(id);
      dialog.current?.close();
      onDeleted();
    } catch (cause: unknown) {
      setError(errorMessage(cause));
      setPending(false);
    }
  }

  return <>
    <Button ref={triggerRef} appearance="product" tone="danger" aria-haspopup="dialog"
      onClick={() => { setError(''); dialog.current?.showModal(); }}>Delete story</Button>
    <ProductDialog dialogRef={dialog} title="Delete story?" pending={pending} onClose={() => triggerRef.current?.focus()}>
      <p>Delete “{title}” with its likes and comments? This cannot be undone.</p>
      <Button appearance="product" tone="danger" loading={pending} onClick={() => { void confirm(); }}>
        {pending ? 'Deleting…' : 'Delete permanently'}
      </Button>
      <ErrorMessage message={error} />
    </ProductDialog>
  </>;
}
