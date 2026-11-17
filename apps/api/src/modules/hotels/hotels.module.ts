import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { hotelDefinitions } from './persistence/hotels.schemas';
import { HotelAssignmentService } from './hotel-assignment.service';

@Module({ imports: [MongooseModule.forFeature(hotelDefinitions)], providers: [HotelAssignmentService], exports: [HotelAssignmentService] })
export class HotelsModule {}
