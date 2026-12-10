'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { getAuthCapabilities, type GoogleAuthIntent } from '../../lib/api';

interface GoogleAuthButtonProps {
  intent: GoogleAuthIntent;
  pending: boolean;
  disabled?: boolean;
  onStart: () => void;
}

export function GoogleAuthButton({
  intent,
  pending,
  disabled = false,
  onStart,
}: GoogleAuthButtonProps): ReactElement | null {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    getAuthCapabilities(controller.signal)
      .then(capabilities => {
        if (!controller.signal.aborted) {
          setAvailable(capabilities.google);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAvailable(false);
        }
      });

    return () => controller.abort();
  }, []);

  if (!available) return null;

  return (
    <button
      type="button"
      className="secondary"
      disabled={pending || disabled}
      aria-busy={pending}
      onClick={onStart}
    >
      {pending
        ? 'Connecting to Google…'
        : intent === 'register'
          ? 'Sign up with Google'
          : 'Sign in with Google'}
    </button>
  );
}
