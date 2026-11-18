import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { flightDefinitions } from './persistence/flights.schemas';
import { AirlineMediaProvider } from './airline-media.provider';

@Module({
  imports: [MongooseModule.forFeature(flightDefinitions)],
  providers: [AirlineMediaProvider],
  exports: [AirlineMediaProvider],
})
export class FlightsModule {}
