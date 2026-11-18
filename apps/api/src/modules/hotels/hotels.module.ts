import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { HotelMediaProvider } from './hotel-media.provider';

@Module({
  imports: [MongooseModule.forFeature(hotelDefinitions)],
  providers: [HotelMediaProvider],
  exports: [HotelMediaProvider],
})
export class HotelsModule {}
