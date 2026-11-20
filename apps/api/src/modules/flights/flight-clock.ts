/**
 * GEN-11: the server clock. Operations whose transactions may be retried read it once per attempt, so a delayed or
 * retried attempt never uses a stale instant; tests pass a controllable clock.
 */
export interface FlightClock {
  now(): Date;
}

/** The real server clock used by the HTTP controllers. */
export const systemFlightClock: FlightClock = { now: (): Date => new Date() };
