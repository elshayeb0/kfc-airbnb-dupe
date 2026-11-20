import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { HotelBookingsService } from './hotel-bookings.service';
import { HotelReservationsService } from './hotel-reservations.service';

/** Milliseconds between maintenance passes; a non-positive value disables the timer (tests call runOnce). */
export const HOTEL_MAINTENANCE_INTERVAL: unique symbol = Symbol('HOTEL_MAINTENANCE_INTERVAL');
/** Upper bound of reservations each kind of work touches in one pass. */
export const HOTEL_MAINTENANCE_BATCH: number = 50;

/** What one pass changed. */
export interface MaintenancePass {
  readonly expiredHolds: number;
  readonly completedStays: number;
}

/**
 * HTL-18/23: periodically expires overdue holds (releasing only their own claims) and completes stays whose
 * accepted local checkout instant has passed, in bounded batches. Correctness across processes comes from the
 * conditional, per-booking transitions in the services, which recheck status and time on write; the in-process
 * flag only avoids overlapping passes in one process. Reads also reconcile these states, but are not the only trigger.
 */
@Injectable()
export class HotelMaintenanceWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger: Logger = new Logger(HotelMaintenanceWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running: boolean = false;

  constructor(
    private readonly holds: HotelBookingsService,
    private readonly reservations: HotelReservationsService,
    @Inject(HOTEL_MAINTENANCE_INTERVAL) private readonly intervalMilliseconds: number,
  ) {}

  onApplicationBootstrap(): void {
    if (this.intervalMilliseconds <= 0) return;
    this.timer = setInterval((): void => { void this.runOnce(new Date()); }, this.intervalMilliseconds);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** One bounded pass; a failure is logged with a safe error type and the work is retried on the next pass. */
  async runOnce(now: Date): Promise<MaintenancePass> {
    if (this.running) return { expiredHolds: 0, completedStays: 0 };
    this.running = true;
    try {
      const expiredHolds: number = await this.holds.expireDueHolds(now, HOTEL_MAINTENANCE_BATCH);
      const completedStays: number = await this.reservations.completeDueStays(now, HOTEL_MAINTENANCE_BATCH);
      return { expiredHolds, completedStays };
    } catch (error: unknown) {
      this.logger.error({ event: 'hotel_maintenance_failed', errorType: error instanceof Error ? error.name : 'UnknownError' });
      return { expiredHolds: 0, completedStays: 0 };
    } finally {
      this.running = false;
    }
  }
}
