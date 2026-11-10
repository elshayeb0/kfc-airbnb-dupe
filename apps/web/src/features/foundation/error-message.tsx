import type { ReactElement } from 'react';
import { ApiError } from '../../lib/api';

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const context: string = error.requestId ? ` Request: ${error.requestId}.` : '';
    const setup: string = error.status === 404 ? ' Start the API with database integration enabled and seed the reference records.' : '';
    return `${error.message}${error.details.length ? ` ${error.details.join(' ')}` : ''}${setup}${context}`;
  }
  if (error instanceof Error) return error.message;
  return 'An unexpected request failure occurred. Retry the request and inspect the API logs.';
}

export function ErrorMessage({ message }: { message: string }): ReactElement | null {
  return message ? <p className="notice error" role="alert">{message}</p> : null;
}
