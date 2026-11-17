import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReferenceModule } from '../reference/reference.module';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { HotelsService } from './hotels.service';

@Module({
  imports: [MongooseModule.forFeature(hotelDefinitions), ReferenceModule],
  providers: [HotelsService],
  exports: [],
})
export class HotelsModule {}