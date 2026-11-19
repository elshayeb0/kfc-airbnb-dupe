import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { PaymentSettlementService } from './settlement.service';

/** Milliseconds between recovery passes; a non-positive value disables the timer. */
export const PAYMENT_RECOVERY_INTERVAL: unique symbol = Symbol('PAYMENT_RECOVERY_INTERVAL');
const batchSize: number = 25;

/**
 * PAY-01/03: periodically re-drives due webhook receipts, pending refund actions and expired-hold intent
 * cancellation. Correctness across processes comes from the fenced database leases in
 * PaymentSettlementService; the in-process flag only avoids overlapping passes in one process.
 */
@Injectable()
export class PaymentRecoveryWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger: Logger = new Logger(PaymentRecoveryWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running: boolean = false;

  constructor(
    private readonly settlement: PaymentSettlementService,
    @Inject(PAYMENT_RECOVERY_INTERVAL) private readonly intervalMilliseconds: number,
  ) {}

  onApplicationBootstrap(): void {
    if (this.intervalMilliseconds <= 0) return;
    this.timer = setInterval((): void => { void this.runOnce(); }, this.intervalMilliseconds);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** One bounded recovery pass; failures are logged with a safe error type and retried on the next pass. */
  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.settlement.runRecovery(batchSize);
    } catch (error: unknown) {
      this.logger.error({ event: 'payment_recovery_failed', errorType: error instanceof Error ? error.name : 'UnknownError' });
    } finally {
      this.running = false;
    }
  }
}
