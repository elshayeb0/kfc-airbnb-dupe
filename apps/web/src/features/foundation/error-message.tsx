import type { ReactElement } from 'react';
import { ApiError, type ApiFieldError } from '../../lib/api';

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const context: string = error.requestId ? ` Request: ${error.requestId}.` : '';
    if (error.status >= 500) return `This service is temporarily unavailable. Please try again.${context}`;
    return `${error.message}${!error.fieldErrors.length && error.details.length ? ` ${error.details.join(' ')}` : ''}${context}`;
  }
  if (error instanceof TypeError) return 'The connection was interrupted. Please try again.';
  if (error instanceof Error) return error.message;
  return 'We couldn’t complete this request. Please try again.';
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
