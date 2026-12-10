import type {
  CookieOptions,
  Request,
  Response,
} from 'express';

import { readCookie } from '../cookies';

export const GOOGLE_BINDING_COOKIE =
  '__Host-travel_google_oauth';

export const GOOGLE_BINDING_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
};

/**
 * Invalidate the authoritative lease before clearing its cookie.
 * Requests without a pending Google flow require no database operation.
 */
export async function invalidatePendingGoogleAuthentication(
  request: Request,
  response: Response,
  invalidate: (binding: string) => Promise<void>,
): Promise<void> {
  const binding = readCookie(
    request,
    GOOGLE_BINDING_COOKIE,
  );

  if (!binding) return;

  await invalidate(binding);

  response.clearCookie(
    GOOGLE_BINDING_COOKIE,
    GOOGLE_BINDING_COOKIE_OPTIONS,
  );
}
