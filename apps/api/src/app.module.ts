import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MongooseError } from 'mongoose';

import { AppRefundAdapter } from './app-refund.adapter';
import { AppModificationFundingAdapter } from './app-modification-funding.adapter';
import { APP_CONFIG, AppConfig } from './platform/config';
import { AccountLifecycleModule } from './modules/accounts/account-lifecycle.module';
import { AccountsModule } from './modules/accounts/accounts.module';
import { ReferenceModule } from './modules/reference/reference.module';
import { FLIGHT_NOTIFICATION_WRITER, FLIGHT_REFUND_OPERATIONS, FLIGHT_MODIFICATION_FUNDING, FLIGHT_PAYMENT_BOOKING_SOURCE } from './modules/flights/settlement-contracts';
import { FlightsModule } from './modules/flights/flights.module';
import { FlightModificationSettlementService } from './modules/flights/flight-modification-settlement.service';
import { FlightModificationPaymentAdapter } from './app-modification-payment.adapter';
import { FLIGHT_MODIFICATION_PAYMENT_SUBMISSION } from './modules/flights/flight-modification-api.service';
import type { PaymentBookingSource } from './modules/payments/payment-booking-source';
import type { HotelSettlementOperations } from './modules/hotels/settlement-contracts';
import { HOTEL_NOTIFICATION_WRITER, HOTEL_REFUND_REQUESTS, HOTEL_SETTLEMENT_OPERATIONS } from './modules/hotels/settlement-contracts';
import { HotelsModule } from './modules/hotels/hotels.module';
import { ItinerariesModule } from './modules/itineraries/itineraries.module';
import { CommunityModule } from './modules/community/community.module';
import { FavouritesModule } from './modules/favourites/favourites.module';
import { SharedModule } from './modules/shared/shared.module';
import { HealthController } from './health/health.controller';
import { BookingOwnerAdapter } from './modules/payments/booking-owner.adapter';
import { PAYMENT_BOOKING_SOURCE } from './modules/payments/payment-booking-source';
import { PaymentsModule } from './modules/payments/payments.module';
import { MediaModule } from './modules/shared/media.module';
import { NotificationService } from './modules/shared/notification.service';
import { NotificationModule } from './modules/shared/notification.module';
import { EmailModule } from './modules/shared/email.module';
import { EmailFeatureModule } from './modules/shared/email-feature';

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
    // Both entry points share one acceptance gate. Defence in depth for callers constructing config directly.
    const modificationAcceptance: boolean = config.flightModificationAcceptance === true && config.environment === 'test' &&
      config.database.name.startsWith('giu_airbnb_test_') && config.database.name === config.database.expectedTestName && config.database.name !== config.database.applicationName;
    const flights: DynamicModule = FlightsModule.compose(accounts, {
      imports: [],
      notificationWriter: { provide: FLIGHT_NOTIFICATION_WRITER, useExisting: NotificationService },
      refunds: { provide: FLIGHT_REFUND_OPERATIONS, useClass: AppRefundAdapter },
      modificationFunding: { provide: FLIGHT_MODIFICATION_FUNDING, useClass: AppModificationFundingAdapter },
      modificationMaintenanceIntervalMs: config.environment === 'test' ? 0 : 60_000,
      modificationApiEnabled: modificationAcceptance,
      modificationSubmission: { provide: FLIGHT_MODIFICATION_PAYMENT_SUBMISSION, useClass: FlightModificationPaymentAdapter },
    });
    const hotels: DynamicModule = HotelsModule.register(config, accounts, {
      provide: HOTEL_NOTIFICATION_WRITER, useExisting: NotificationService,
    }, { provide: HOTEL_REFUND_REQUESTS, useClass: AppRefundAdapter });
    const payments: DynamicModule = PaymentsModule.register(config, accounts, {
      imports: [flights, hotels],
      bookingSource: { provide: PAYMENT_BOOKING_SOURCE,
        inject: [FLIGHT_PAYMENT_BOOKING_SOURCE, HOTEL_SETTLEMENT_OPERATIONS, FlightModificationSettlementService],
        useFactory: (flightOwner: PaymentBookingSource, hotelOwner: HotelSettlementOperations, modificationOwner: FlightModificationSettlementService): PaymentBookingSource =>
          new BookingOwnerAdapter(flightOwner, hotelOwner, modificationAcceptance ? modificationOwner : undefined),
      },
    });
    const itineraries: DynamicModule = ItinerariesModule.register(
      config,
      accounts,
      hotels,
      flights,
      payments,
    );
    const community: DynamicModule = CommunityModule.register(
      accounts,
      itineraries,
      hotels,
    );

    return {
      module: AppModule,
      imports: [
        EmailFeatureModule.register(config.identity.enabled),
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
        AccountLifecycleModule.register(accounts, flights, hotels, payments),
        ReferenceModule,
        flights,
        hotels,
        itineraries,
        community,
        FavouritesModule.register(accounts, hotels, itineraries),
        SharedModule,
        NotificationModule.register(accounts),
        EmailModule.register(config, accounts),
        MediaModule.register(accounts, itineraries, hotels, community, flights),
        payments,
      ],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      controllers: [HealthController],
    };
  }
}
