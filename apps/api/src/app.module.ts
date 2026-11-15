import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MongooseError } from 'mongoose';
import { APP_CONFIG, AppConfig } from './platform/config';
import { AccountsModule } from './modules/accounts/accounts.module';
import { ReferenceModule } from './modules/reference/reference.module';
import { FlightsModule } from './modules/flights/flights.module';
import { HotelsModule } from './modules/hotels/hotels.module';
import { ItinerariesModule } from './modules/itineraries/itineraries.module';
import { CommunityModule } from './modules/community/community.module';
import { SharedModule } from './modules/shared/shared.module';
import { HealthController } from './health/health.controller';
import { PaymentsModule } from './modules/payments/payments.module';
@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    // One configured Accounts registration, shared with every feature module that needs its guards.
    const accounts: DynamicModule | null = config.database ? AccountsModule.register(config) : null;
    return {
      module: AppModule,
      imports: config.database && accounts ? [MongooseModule.forRoot(config.database.uri, {
        dbName: config.database.name, autoIndex: false, autoCreate: false,
        maxPoolSize: 10, minPoolSize: 0,
        serverSelectionTimeoutMS: 5000, retryAttempts: 2, retryDelay: 500,
        connectionErrorFactory: (): MongooseError => new MongooseError('Database connection failed; check Atlas access, network settings and local MONGODB_URI configuration'),
      }), accounts, ReferenceModule, FlightsModule, HotelsModule, ItinerariesModule.register(accounts), CommunityModule, SharedModule, PaymentsModule] : [],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      controllers: [HealthController],
    };
  }
}
