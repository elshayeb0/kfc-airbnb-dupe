import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReferenceModule } from '../reference/reference.module';
import { HotelBookingsController } from './hotel-bookings.controller';
import { HotelBookingsService } from './hotel-bookings.service';
import { HotelInventoryReader } from './hotel-inventory.reader';
import { HotelsController } from './hotels.controller';
import { HotelsService } from './hotels.service';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { RoomsService } from './rooms.service';

@Module({})
export class HotelsModule {
  /**
   * HTL-01..15 wiring (pending Ziad's review). `accounts` must be the same AccountsModule instance AppModule
   * imports: Nest identifies dynamic modules by reference, so a second register() call would build a second
   * Accounts module. Importing it gives the controller AuthGuard and RolesGuard.
   */
  static register(accounts: DynamicModule): DynamicModule {
    return {
      module: HotelsModule,
      imports: [MongooseModule.forFeature(hotelDefinitions), ReferenceModule, accounts],
      controllers: [HotelsController, HotelBookingsController],
      providers: [HotelsService, RoomsService, HotelInventoryReader, HotelBookingsService],
      exports: [],
    };
  }
}
