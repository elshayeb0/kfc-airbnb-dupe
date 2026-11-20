/**
 * HTL-18: the server clock for hotel operations whose transactions may be retried. They read it once per transaction
 * attempt, so a delayed or retried attempt never uses a stale instant; tests pass a controllable clock.
 */
export interface HotelClock {
  now(): Date;
}

/** The real server clock used by the HTTP controllers. */
export const systemHotelClock: HotelClock = { now: (): Date => new Date() };
