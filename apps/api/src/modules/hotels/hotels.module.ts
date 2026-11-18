import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { hotelDefinitions } from './persistence/hotels.schemas';

@Module({ imports: [MongooseModule.forFeature(hotelDefinitions)], exports: [] })
export class HotelsModule {}
