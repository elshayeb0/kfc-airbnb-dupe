import { DynamicModule, Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { AccountDeactivationController, AdminAccountLifecycleController } from './account-lifecycle.controller';
import { AccountLifecycleWorkflow } from './account-lifecycle.workflow';

/** ACC-12/15/16/17: compose Accounts with booking owners without a feature module cycle. */
@Module({})
export class AccountLifecycleModule {
  static register(accounts: DynamicModule, flights: DynamicModule, hotels: DynamicModule, payments: DynamicModule): DynamicModule {
    return {
      module: AccountLifecycleModule,
      imports: [accounts, flights, hotels, payments, SharedModule],
      controllers: [AdminAccountLifecycleController, AccountDeactivationController],
      providers: [AccountLifecycleWorkflow],
    };
  }
}
