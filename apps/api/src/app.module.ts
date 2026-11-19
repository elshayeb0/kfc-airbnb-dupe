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
import { MediaModule } from './modules/shared/media.module';
@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    if (!config.database) return { module: AppModule, imports: [], providers: [{ provide: APP_CONFIG, useValue: config }], controllers: [HealthController] };
    // One shared instance: Nest identifies dynamic modules by reference, and Itineraries and Payments need the accounts guards.
    const accounts: DynamicModule = AccountsModule.register(config);
    const itineraries: DynamicModule = ItinerariesModule.register(config, accounts);
    return {
      module: AppModule,
      imports: [
  MongooseModule.forRoot(config.database.uri, {
    dbName: config.database.name,
    autoIndex: false,
    autoCreate: false,
    maxPoolSize: 10,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 5000,
    retryAttempts: 2,
    retryDelay: 500,
    connectionErrorFactory: (): MongooseError =>
      new MongooseError(
        'Database connection failed; check Atlas access, network settings and local MONGODB_URI configuration',
      ),
  }),
  accounts,
  ReferenceModule,
  FlightsModule,
  HotelsModule,
  itineraries,
  CommunityModule,
  SharedModule,
  MediaModule.register(itineraries),
  PaymentsModule.register(config, accounts),
],
     providers: [{ provide: APP_CONFIG, useValue: config }],
      controllers: [HealthController],
    };
  }
}