'use client';

import { useEffect } from 'react';
import { installAeroCursor } from '../lib/aero-cursor/runtime.mjs';

export function AeroCursor(): null {
  useEffect(() => {
    try {
      return installAeroCursor();
    } catch (error) {
      console.error('[AERO] Cursor initialization failed.', error);
      return undefined;
    }
  }, []);

  return null;
}
