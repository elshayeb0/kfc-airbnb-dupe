import { DynamicModule, Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { AccountDeactivationController, AdminAccountLifecycleController } from './account-lifecycle.controller';
import { AccountLifecycleWorkflow } from './account-lifecycle.workflow';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AdminAnalyticsWorkflow } from './admin-analytics.workflow';

/** ACC-12/15/16/17, BON-01: compose Accounts with booking owners and Payments without a feature module cycle. */
@Module({})
export class AccountLifecycleModule {
  static register(accounts: DynamicModule, flights: DynamicModule, hotels: DynamicModule, payments: DynamicModule): DynamicModule {
    return {
      module: AccountLifecycleModule,
      imports: [accounts, flights, hotels, payments, SharedModule],
      controllers: [AdminAccountLifecycleController, AccountDeactivationController, AdminAnalyticsController],
      providers: [AccountLifecycleWorkflow, AdminAnalyticsWorkflow],
    };
  }
}
