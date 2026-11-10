import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { flightDefinitions } from './persistence/flights.schemas';

@Module({ imports: [MongooseModule.forFeature(flightDefinitions)], exports: [] })
export class FlightsModule {}
