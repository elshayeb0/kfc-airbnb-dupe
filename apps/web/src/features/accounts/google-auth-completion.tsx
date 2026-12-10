'use client';

import {
  useEffect,
  useRef,
  type ReactElement,
} from 'react';

import {
  ApiError,
  finalizeGoogleAuth,
} from '../../lib/api';

function failureStatus(cause: unknown): string {
  if (!(cause instanceof ApiError)) return 'failed';

  switch (cause.code) {
    case 'GOOGLE_REGISTRATION_REQUIRED':
      return 'registration-required';

    case 'GOOGLE_ACCOUNT_LINK_REQUIRED':
      return 'link-required';

    case 'GOOGLE_EMAIL_NOT_ELIGIBLE':
      return 'email-ineligible';

    default:
      return 'failed';
  }
}

export function GoogleAuthCompletion({
  retryDestination,
}: {
  retryDestination: string | null;
}): ReactElement {
  const pending = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    let active = true;

    // Reuse the same operation across Strict Mode effect replays.
    if (!pending.current) {
      const fragment = new URLSearchParams(
        window.location.hash.slice(1),
      );

      const ticket = fragment.get('ticket');

      // Remove the short-lived ticket from browser history immediately.
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search,
      );

      pending.current = ticket
        ? finalizeGoogleAuth(ticket)
        : Promise.reject(
            new Error('Google authentication expired.'),
          );
    }

    void pending.current.then(
      returnTo => {
        if (!active) return;

        const destination = new URL(
          '/account',
          window.location.origin,
        );

        destination.searchParams.set('google', 'success');

        if (returnTo) {
          destination.searchParams.set('returnTo', returnTo);
        }

        // The account route validates returnTo again before navigation.
        window.location.replace(destination.toString());
      },
      (cause: unknown) => {
        if (!active) return;

        const destination = new URL(
          '/account',
          window.location.origin,
        );

        destination.searchParams.set(
          'google',
          failureStatus(cause),
        );

        if (retryDestination) {
          destination.searchParams.set(
            'returnTo',
            retryDestination,
          );
        }

        window.location.replace(destination.toString());
      },
    );

    return () => {
      active = false;
    };
  }, [retryDestination]);

  return (
    <section className="panel" aria-busy="true">
      <p className="eyebrow">Traveler access</p>
      <h1>Completing your sign-in</h1>
      <p role="status" aria-live="polite">
        Establishing your secure aero session…
      </p>
    </section>
  );
}
