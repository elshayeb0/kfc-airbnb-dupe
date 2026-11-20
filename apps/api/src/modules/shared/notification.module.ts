import { DynamicModule, Module } from '@nestjs/common';
import { NotificationController } from './notification.controller';
import { SharedModule } from './shared.module';

/**
 * GEN-01: the recipient notification routes. They need the Accounts guards, while Accounts imports SharedModule
 * for its audit writer, so the controller lives here (composed by the application) instead of in SharedModule.
 * `accounts` must be the application's single AccountsModule registration.
 */
@Module({})
export class NotificationModule {
    static register(accounts: DynamicModule): DynamicModule {
        return { module: NotificationModule, imports: [SharedModule, accounts], controllers: [NotificationController] };
    }
}
