import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../../platform/config';
import { ReferenceModule } from '../reference/reference.module';
import { HOTEL_SEARCH_OPERATIONS } from './contracts';
import { HotelBookingPresenter } from './hotel-booking.presenter';
import { HotelBookingsController, ReviewsController } from './hotel-bookings.controller';
import { HotelBookingsService } from './hotel-bookings.service';
import { HotelRequestKeys } from './hotel-idempotency';
import { HotelSettlementService } from './hotel-settlement.service';
import { HOTEL_NOTIFICATION_WRITER, HOTEL_REFUND_REQUESTS, HOTEL_SETTLEMENT_OPERATIONS } from './settlement-contracts';
import { UnavailableNotificationWriter, UnavailableRefundRequests } from './unavailable-integration-ports';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { HOTEL_MAINTENANCE_INTERVAL, HotelMaintenanceWorker } from './hotel-maintenance.worker';
import { HotelReservationsService } from './hotel-reservations.service';
import { HotelReviewsService } from './hotel-reviews.service';
import { HotelsController } from './hotels.controller';
import { HotelsService } from './hotels.service';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { RoomsService } from './rooms.service';

/** HTL-18/23: one maintenance pass a minute outside tests (tests run passes explicitly). */
const MAINTENANCE_INTERVAL_MILLISECONDS: number = 60_000;

@Module({})
export class HotelsModule {
  /**
   * HTL-01..15 wiring (pending Ziad's review). `accounts` must be the same AccountsModule instance AppModule
   * imports: Nest identifies dynamic modules by reference, so a second register() call would build a second
   * Accounts module. Importing it gives the controller AuthGuard and RolesGuard. The only export is the
   * HOTEL_SEARCH_OPERATIONS token (HTL-11/ITN-25); other domains import this same registered instance.
   * `config` only sets the maintenance interval (HTL-18/23), disabled in the test environment.
   */
  static register(config: AppConfig, accounts: DynamicModule): DynamicModule {
    return {
      module: HotelsModule,
      imports: [MongooseModule.forFeature(hotelDefinitions), ReferenceModule, accounts],
      controllers: [HotelsController, HotelBookingsController, ReviewsController],
      providers: [HotelsService, RoomsService, HotelInventoryReader, HotelRequestKeys, HotelBookingsService, HotelBookingPresenter, HotelReservationsService, HotelReviewsService, HotelSettlementService, HotelMaintenanceWorker,
        { provide: HOTEL_SEARCH_OPERATIONS, useExisting: HotelsService },
        { provide: HOTEL_MAINTENANCE_INTERVAL, useValue: config.environment === 'test' ? 0 : MAINTENANCE_INTERVAL_MILLISECONDS },
        { provide: HOTEL_SETTLEMENT_OPERATIONS, useExisting: HotelSettlementService },
        // Fail-closed until the integration layer provides Shared's NotificationWriter and the Payments refund operation.
        { provide: HOTEL_NOTIFICATION_WRITER, useClass: UnavailableNotificationWriter },
        { provide: HOTEL_REFUND_REQUESTS, useClass: UnavailableRefundRequests },
      ],
      exports: [HOTEL_SEARCH_OPERATIONS, HOTEL_SETTLEMENT_OPERATIONS],
    };
  }
}
