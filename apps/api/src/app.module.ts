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
import { NotificationModule } from './modules/shared/notification.module';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    if (!config.database) {
      return {
        module: AppModule,
        imports: [],
        providers: [{ provide: APP_CONFIG, useValue: config }],
        controllers: [HealthController],
      };
    }

    // Reuse one Accounts instance for all modules that need its guards.
    const accounts: DynamicModule = AccountsModule.register(config);
    const flights: DynamicModule = FlightsModule.register(accounts);
    const hotels: DynamicModule = HotelsModule.register(config, accounts);
    const itineraries: DynamicModule = ItinerariesModule.register(
      config,
      accounts,
      hotels,
      flights,
    );
    const community: DynamicModule = CommunityModule.register(
      accounts,
      itineraries,
    );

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
        flights,
        hotels,
        itineraries,
        community,
        SharedModule,
        NotificationModule.register(accounts),
        MediaModule.register(accounts, itineraries, hotels, community, flights),
        PaymentsModule.register(config, accounts),
      ],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      controllers: [HealthController],
    };
  }
}
