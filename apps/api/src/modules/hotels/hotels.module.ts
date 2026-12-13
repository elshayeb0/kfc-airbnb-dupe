import { SharedModule } from '../shared/shared.module';
import { DynamicModule, Module, Provider } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../../platform/config';
import { ReferenceModule } from '../reference/reference.module';
import { HOTEL_SEARCH_OPERATIONS, PUBLIC_HOTEL_SUMMARIES } from './contracts';
import { PublicHotelSummariesService } from './public-hotel-summaries.service';
import { HotelAccountLifecycleService } from './hotel-account-lifecycle.service';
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
import { HotelReviewsService, REVIEW_MODERATION_TARGET } from './hotel-reviews.service';
import { HotelsController } from './hotels.controller';
import { HotelsService } from './hotels.service';
import { RoomsService } from './rooms.service';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { HotelMediaProvider } from './hotel-media.provider';

/** HTL-18/23: one maintenance pass a minute outside tests (tests run passes explicitly). */
const MAINTENANCE_INTERVAL_MILLISECONDS: number = 60_000;

@Module({})
export class HotelsModule {
  static register(config: AppConfig, accounts: DynamicModule, notifications?: Provider, refunds?: Provider): DynamicModule {
    return {
      module: HotelsModule,
      imports: [SharedModule, MongooseModule.forFeature(hotelDefinitions), ReferenceModule, accounts],
      controllers: [HotelsController, HotelBookingsController, ReviewsController],
      providers: [HotelAccountLifecycleService, HotelsService, RoomsService, HotelInventoryReader, HotelRequestKeys, HotelBookingsService, HotelBookingPresenter, HotelReservationsService, HotelReviewsService, HotelSettlementService, HotelMaintenanceWorker, HotelMediaProvider, PublicHotelSummariesService,
        { provide: HOTEL_SEARCH_OPERATIONS, useExisting: HotelsService },
        { provide: PUBLIC_HOTEL_SUMMARIES, useExisting: PublicHotelSummariesService },
        { provide: REVIEW_MODERATION_TARGET, useExisting: HotelReviewsService },
        { provide: HOTEL_MAINTENANCE_INTERVAL, useValue: config.environment === 'test' ? 0 : MAINTENANCE_INTERVAL_MILLISECONDS },
        { provide: HOTEL_SETTLEMENT_OPERATIONS, useExisting: HotelSettlementService },
        // Isolated module fixtures can retain fail-closed ports.
        notifications ?? { provide: HOTEL_NOTIFICATION_WRITER, useClass: UnavailableNotificationWriter },
        refunds ?? { provide: HOTEL_REFUND_REQUESTS, useClass: UnavailableRefundRequests },
      ],
      exports: [REVIEW_MODERATION_TARGET, HotelAccountLifecycleService, HOTEL_SEARCH_OPERATIONS, HOTEL_SETTLEMENT_OPERATIONS, HotelMediaProvider, PUBLIC_HOTEL_SUMMARIES],
    };
  }
}
