import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AppConfig } from '../../platform/config';
import { AccountsModule } from '../accounts/accounts.module';
import { ReferenceModule } from '../reference/reference.module';
import { AirlinesController } from './airlines.controller';
import { AirlinesService } from './airlines.service';
import { FlightBookingReadsService } from './flight-booking-reads.service';
import { FlightBookingPresenter } from './flight-booking.presenter';
import { FlightBookingsController } from './flight-bookings.controller';
import { FlightHoldsService } from './flight-holds.service';
import { FlightLifecycleService } from './flight-lifecycle.service';
import { FlightSearchService } from './flight-search.service';
import { FlightsController } from './flights.controller';
import { FlightsService } from './flights.service';
import { OptionalActorGuard } from './optional-actor.guard';
import { flightDefinitions } from './persistence/flights.schemas';

/** Flights need the accounts guards and the reference airports, so the module is registered with the application configuration. */
@Module({})
export class FlightsModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: FlightsModule,
      imports: [MongooseModule.forFeature(flightDefinitions), AccountsModule.register(config), ReferenceModule],
      controllers: [AirlinesController, FlightsController, FlightBookingsController],
      providers: [AirlinesService, FlightsService, FlightSearchService, FlightBookingPresenter, FlightHoldsService, FlightLifecycleService, FlightBookingReadsService, OptionalActorGuard],
      // PAY-01/03 and ACC-16 call the narrow booking operations (confirmation and FlightBookingReadOperations) on this service.
      exports: [FlightLifecycleService],
    };
  }
}