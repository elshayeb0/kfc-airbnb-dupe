import { SharedModule } from '../shared/shared.module';
import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReferenceModule } from '../reference/reference.module';
import { HOTEL_SEARCH_OPERATIONS } from './contracts';
import { HotelBookingsController } from './hotel-bookings.controller';
import { HotelBookingsService } from './hotel-bookings.service';
import { HotelRequestKeys } from './hotel-idempotency';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { HotelsController } from './hotels.controller';
import { HotelsService } from './hotels.service';
import { RoomsService } from './rooms.service';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { HotelMediaProvider } from './hotel-media.provider';

@Module({})
export class HotelsModule {
  static register(accounts: DynamicModule): DynamicModule {
    return {
      module: HotelsModule,
      imports: [
        SharedModule,
        MongooseModule.forFeature(hotelDefinitions),
        ReferenceModule,
        accounts,
      ],
      controllers: [HotelsController, HotelBookingsController],
      providers: [
        HotelsService,
        RoomsService,
        HotelInventoryReader,
        HotelRequestKeys,
        HotelBookingsService,
        {
          provide: HOTEL_SEARCH_OPERATIONS,
          useExisting: HotelsService,
        },
        HotelMediaProvider,
      ],
      exports: [HOTEL_SEARCH_OPERATIONS, HotelMediaProvider],
    };
  }
}
