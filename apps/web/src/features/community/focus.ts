'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** [ref for the button that opens the panel, request() to call when the panel closes without leaving the page]. */
export type ReturnFocus<T extends HTMLElement> = readonly [RefObject<T | null>, () => void];

/**
 * WEB-01: keyboard users must not lose their place. When a confirmation or edit panel closes, focus returns to the
 * button that opened it once that button is rendered again; `openState` is whatever value switches the panel.
 */
export function useReturnFocus<T extends HTMLElement>(openState: unknown): ReturnFocus<T> {
  const ref = useRef<T | null>(null);
  const requested = useRef<boolean>(false);
  useEffect((): void => {
    if (!requested.current || ref.current === null) return;
    requested.current = false;
    ref.current.focus();
  }, [openState]);
  return [ref, (): void => { requested.current = true; }];
}
