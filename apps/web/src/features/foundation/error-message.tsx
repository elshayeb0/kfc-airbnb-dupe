import type { ReactElement } from 'react';
import { ApiError, type ApiFieldError } from '../../lib/api';

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const context: string = error.requestId ? ` Request: ${error.requestId}.` : '';
    const setup: string = error.status === 404 ? ' Start the API with database integration enabled and seed the reference records.' : '';
    return `${error.message}${!error.fieldErrors.length && error.details.length ? ` ${error.details.join(' ')}` : ''}${setup}${context}`;
  }
  if (error instanceof Error) return error.message;
  return 'An unexpected request failure occurred. Retry the request and inspect the API logs.';
}

export function fieldErrors(error: unknown): readonly ApiFieldError[] {
  return error instanceof ApiError ? error.fieldErrors : [];
}

export function fieldMessage(errors: readonly ApiFieldError[], field: string): string {
  return errors.filter((error: ApiFieldError): boolean => error.field === field).map((error: ApiFieldError): string => error.message).join(' ');
}

export function FieldErrorMessage({ id, errors, field }: { id: string; errors: readonly ApiFieldError[]; field: string }): ReactElement | null {
  const message: string = fieldMessage(errors, field);
  return message ? <p id={id} className="notice error" role="alert">{message}</p> : null;
}

export function ErrorMessage({ message }: { message: string }): ReactElement | null {
  return message ? <p className="notice error" role="alert">{message}</p> : null;
}
