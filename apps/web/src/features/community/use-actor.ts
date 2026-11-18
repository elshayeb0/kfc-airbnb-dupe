'use client';

import { useEffect, useState } from 'react';
import { ApiError, currentActor, type Actor } from '../../lib/api';
import { errorMessage } from '../foundation/error-message';

export type ActorState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'signedOut' }
  | { readonly kind: 'signedIn'; readonly actor: Actor }
  | { readonly kind: 'failed'; readonly message: string };

/** ACC-19: the current session, refreshed once if expired. Only 401 means signed out; other failures are shown. */
export function useActor(): ActorState {
  const [state, setState] = useState<ActorState>({ kind: 'checking' });
  useEffect((): (() => void) => {
    let active: boolean = true;
    currentActor().then(
      (actor: Actor): void => { if (active) setState({ kind: 'signedIn', actor }); },
      (cause: unknown): void => {
        if (!active) return;
        setState(cause instanceof ApiError && cause.status === 401 ? { kind: 'signedOut' } : { kind: 'failed', message: errorMessage(cause) });
      },
    );
    return (): void => { active = false; };
  }, []);
  return state;
}

/** BLG-01: only an active registered traveller writes stories; administrators and provider moderators do not. */
export function canWriteStories(actor: Actor): boolean {
  return actor.role === 'RegisteredUser' && actor.status === 'Active' && !actor.mustChangePassword;
}
