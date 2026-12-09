'use client';

import { useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import type { ApiFieldError } from '../../lib/api';
import { parseTags, type PostInput, type PublicationStatus } from '../../lib/community-api';
import { ErrorMessage, errorMessage, fieldErrors } from '../foundation/error-message';
import { Input, Textarea } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

export interface PostFormValues {
  title: string;
  body: string;
  tags: string;
}

interface PostFormProps {
  initial: PostFormValues;
  /** Saves the input; a rejection is shown in the form and the typed values stay. */
  save: (input: PostInput) => Promise<void>;
  /** Extra guidance for a specific failure, such as an idempotency or edit conflict. */
  explain: (error: unknown) => ReactNode;
}

/** Field errors arrive as "title", "body", "tags" or "tags.<index>"; all tag problems belong under the tags field. */
function messagesFor(errors: readonly ApiFieldError[], field: string): string {
  return errors.filter((error: ApiFieldError): boolean => error.field === field || error.field.startsWith(`${field}.`))
    .map((error: ApiFieldError): string => error.message).join(' ');
}

/** BLG-01/04/08: the shared write and edit form; plain text only, validated by the API for every caller. */
export function PostForm({ initial, save, explain }: PostFormProps): ReactElement {
  const [values, setValues] = useState<PostFormValues>(initial);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);
  const errors: readonly ApiFieldError[] = fieldErrors(error);

  async function submit(status: PublicationStatus): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await save({ title: values.title, body: values.body, tags: parseTags(values.tags), publicationStatus: status });
    } catch (cause: unknown) {
      setError(cause);
      setPending(false);
    }
  }

  function field(name: keyof PostFormValues, label: string, control: (props: { id: string; invalid: boolean; describedBy: string | undefined }) => ReactElement, hint: string): ReactElement {
    const message: string = messagesFor(errors, name);
    const id: string = `post-${name}`;
    return <div className={`community-field community-field-${name}`}>
      <label htmlFor={id}>{label}</label>
      {control({ id, invalid: message !== '', describedBy: message ? `${id}-error` : `${id}-hint` })}
      {message ? <p id={`${id}-error`} className="notice error" role="alert">{message}</p> : <p id={`${id}-hint`} className="hint">{hint}</p>}
    </div>;
  }

  return <form className="post-form" noValidate onSubmit={(event: FormEvent<HTMLFormElement>): void => { event.preventDefault(); void submit('Published'); }}>
    <fieldset disabled={pending}>
      <legend className="sr-only">Story details</legend>
      {field('title', 'Title', ({ id, invalid, describedBy }) => <Input appearance="product" id={id} value={values.title} maxLength={150} aria-invalid={invalid} aria-describedby={describedBy}
        onChange={(event): void => setValues({ ...values, title: event.target.value })} />, 'Up to 150 characters.')}
      {field('body', 'Story', ({ id, invalid, describedBy }) => <Textarea appearance="product" id={id} value={values.body} rows={10} maxLength={10000} aria-invalid={invalid} aria-describedby={describedBy}
        onChange={(event): void => setValues({ ...values, body: event.target.value })} />, 'Plain text. Leave an empty line between paragraphs.')}
      {field('tags', 'Tags', ({ id, invalid, describedBy }) => <Input appearance="product" id={id} value={values.tags} aria-invalid={invalid} aria-describedby={describedBy}
        onChange={(event): void => setValues({ ...values, tags: event.target.value })} />, 'Up to 5, separated by commas, e.g. egypt, food.')}
      {error !== null && errors.length === 0 && <ErrorMessage message={errorMessage(error)} />}
      {error !== null && explain(error)}
      <div className="action-row community-editor-actions" role="group" aria-label="Story actions">
        <Button appearance="product" tone="primary" type="submit">{pending ? 'Saving…' : 'Publish'}</Button>
        <Button appearance="product" tone="secondary" onClick={(): void => { void submit('Draft'); }}>Save as draft</Button>
      </div>
    </fieldset>
  </form>;
}
