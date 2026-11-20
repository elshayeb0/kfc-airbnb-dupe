import { SharedModule } from '../shared/shared.module';
import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { ReferenceModule } from '../reference/reference.module';

import { AirlinesController } from './airlines.controller';
import { AirportsController } from './airports.controller';
import { AirlinesService } from './airlines.service';
import { FlightBookingReadsService } from './flight-booking-reads.service';
import { FlightBookingPresenter } from './flight-booking.presenter';
import { FlightBookingsController } from './flight-bookings.controller';
import { FlightHoldsService } from './flight-holds.service';
import { FlightLifecycleService } from './flight-lifecycle.service';
import { FlightRequestKeys } from './flight-request-keys';
import { FlightSearchService } from './flight-search.service';
import { FlightsController } from './flights.controller';
import { FlightsService } from './flights.service';
import { OptionalActorGuard } from './optional-actor.guard';
import { flightDefinitions } from './persistence/flights.schemas';
import { AirlineMediaProvider } from './airline-media.provider';

/** Flights reuse the application's single Accounts registration (guards, eligibility) and the reference airports. */
@Module({})
export class FlightsModule {
  static register(accounts: DynamicModule): DynamicModule {
    return {
      module: FlightsModule,
      imports: [
        SharedModule,
        MongooseModule.forFeature(flightDefinitions),
        accounts,
        ReferenceModule,
      ],
      controllers: [
        AirlinesController,
        AirportsController,
        FlightsController,
        FlightBookingsController,
      ],
      providers: [
        AirlinesService,
        FlightsService,
        FlightSearchService,
        FlightBookingPresenter,
        FlightHoldsService,
        FlightLifecycleService,
        FlightBookingReadsService,
        FlightRequestKeys,
        OptionalActorGuard,
        AirlineMediaProvider,
      ],
      // PAY-01/03 and ACC-16 call the narrow booking operations on FlightLifecycleService; ITN-26 calls FlightSearchService.searchFlights.
      exports: [
        FlightLifecycleService,
        FlightSearchService,
        AirlineMediaProvider,
      ],
    };
  }
}
