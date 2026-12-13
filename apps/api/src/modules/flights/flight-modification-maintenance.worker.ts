import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { FlightHoldsService } from './flight-holds.service';
import { systemFlightClock } from './flight-clock';

export const FLIGHT_MODIFICATION_MAINTENANCE_INTERVAL: unique symbol = Symbol('FLIGHT_MODIFICATION_MAINTENANCE_INTERVAL');

/** Bounded unpaid-claim cleanup. No timer in tests or unconfigured compositions. */
@Injectable()
export class FlightModificationMaintenanceWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger: Logger = new Logger(FlightModificationMaintenanceWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private active: Promise<void> | null = null;
  constructor(private readonly holds: FlightHoldsService,
    @Inject(FLIGHT_MODIFICATION_MAINTENANCE_INTERVAL) private readonly interval: number) {}

  onApplicationBootstrap(): void {
    if (this.interval <= 0) return;
    this.timer = setInterval((): void => {
      if (this.active) return;
      this.active = this.runPass().finally((): void => { this.active = null; });
    }, this.interval);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.active;
  }

  private async runPass(): Promise<void> {
    try { await this.holds.expireDueModifications(systemFlightClock, 50); }
    catch (error: unknown) { this.logger.error({ event: 'flight_modification_maintenance_failed', errorType: error instanceof Error ? error.name : 'UnknownError' }); }
  }
}
