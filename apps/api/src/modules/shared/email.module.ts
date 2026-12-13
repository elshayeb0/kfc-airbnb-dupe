import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../../platform/config';
import { AccountsService } from '../accounts/accounts.service';
import { EMAIL_WORKER_SETTINGS, EmailOutboxWorker, type EmailWorkerSettings } from './email-outbox.worker';
import { DisabledEmailTransport, EMAIL_RECIPIENT_DIRECTORY, EMAIL_TRANSPORT, NodemailerEmailTransport, type EmailTransport } from './email-transport';
import { EmailOutboxSchema } from './persistence/email-outbox.schema';

/** GEN-01-B: poll every five seconds outside tests; tests drive the worker explicitly. */
const DELIVERY_INTERVAL_MILLISECONDS: number = 5_000;

/**
 * GEN-01-B: the SMTP delivery side of the email outbox. Composed by the application with its single Accounts
 * registration, which supplies recipient addresses through AccountsService.readEmailRecipient; Shared never reads the
 * users collection and Accounts never imports this module (no cycle). With the bonus disabled the worker stays idle.
 */
@Module({})
export class EmailModule {
  static register(config: AppConfig, accounts: DynamicModule): DynamicModule {
    const transport: EmailTransport = config.identity.smtp === null ? new DisabledEmailTransport() : new NodemailerEmailTransport(config.identity.smtp);
    const settings: EmailWorkerSettings = {
      enabled: config.identity.enabled, from: config.identity.smtp?.from ?? 'no-reply@example.invalid', payloadKey: config.identity.payloadKey,
      intervalMilliseconds: config.environment === 'test' ? 0 : DELIVERY_INTERVAL_MILLISECONDS, leaseMilliseconds: 60_000, maxAttempts: 5,
    };
    return {
      module: EmailModule,
      imports: [MongooseModule.forFeature([{ name: 'EmailOutbox', schema: EmailOutboxSchema }]), accounts],
      providers: [
        EmailOutboxWorker,
        { provide: EMAIL_TRANSPORT, useValue: transport },
        { provide: EMAIL_RECIPIENT_DIRECTORY, useExisting: AccountsService },
        { provide: EMAIL_WORKER_SETTINGS, useValue: settings },
      ],
      exports: [EmailOutboxWorker],
    };
  }
}
