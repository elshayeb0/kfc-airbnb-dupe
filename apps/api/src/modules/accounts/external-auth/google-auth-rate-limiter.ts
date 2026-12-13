import { Injectable } from '@nestjs/common';
import { ApiException } from '../../../platform/http';

type Operation = 'start' | 'callback' | 'finalize';

interface RateWindow {
  startedAt: number;
  count: number;
}

const WINDOW_MS = 60_000;

const LIMITS: Readonly<Record<Operation, number>> = {
  start: 60,
  callback: 120,
  finalize: 120,
};

/**
 * Bounded process-local protection for development.
 * Production requires distributed ingress/client rate limiting.
 */
@Injectable()
export class GoogleAuthRateLimiter {
  private readonly windows: Record<Operation, RateWindow> = {
    start: { startedAt: 0, count: 0 },
    callback: { startedAt: 0, count: 0 },
    finalize: { startedAt: 0, count: 0 },
  };

  check(operation: Operation, now: number = Date.now()): void {
    const window = this.windows[operation];

    if (now - window.startedAt >= WINDOW_MS || now < window.startedAt) {
      window.startedAt = now;
      window.count = 0;
    }

    if (window.count >= LIMITS[operation]) {
      throw new ApiException(
        429,
        'GOOGLE_RATE_LIMITED',
        'Too many Google authentication requests; try again later',
      );
    }

    window.count++;
  }
}
