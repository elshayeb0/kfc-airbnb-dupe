import { DynamicModule, Module, ModuleMetadata, Provider } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReferenceModule } from '../reference/reference.module';
import { SharedModule } from '../shared/shared.module';
import { AirlineMediaProvider } from './airline-media.provider';
import { AirlinesController } from './airlines.controller';
import { AirportsController } from './airports.controller';
import { AirlinesService } from './airlines.service';
import { FlightAccountLifecycleService } from './flight-account-lifecycle.service';
import { FlightBookingReadsService } from './flight-booking-reads.service';
import { FlightBookingPresenter } from './flight-booking.presenter';
import { FlightBookingsController } from './flight-bookings.controller';
import { FlightHoldsService } from './flight-holds.service';
import { FlightModificationController } from './flight-modification.controller';
import { FLIGHT_MODIFICATION_API_ENABLED, FLIGHT_MODIFICATION_PAYMENT_SUBMISSION, FlightModificationApiService, UnavailableModificationSubmission } from './flight-modification-api.service';
import { FlightModificationSettlementService } from './flight-modification-settlement.service';
import { FLIGHT_MODIFICATION_MAINTENANCE_INTERVAL, FlightModificationMaintenanceWorker } from './flight-modification-maintenance.worker';
import { FlightLifecycleService } from './flight-lifecycle.service';
import { FlightPaymentOperations } from './flight-payment-operations.service';
import { FlightRequestKeys } from './flight-request-keys';
import { FlightSearchService } from './flight-search.service';
import { FlightSeatsService } from './flight-seats.service';
import { FlightsController } from './flights.controller';
import { FlightsService } from './flights.service';
import { OptionalActorGuard } from './optional-actor.guard';
import { flightDefinitions } from './persistence/flights.schemas';
import {
  FLIGHT_NOTIFICATION_WRITER, FLIGHT_PAYMENT_BOOKING_SOURCE, FLIGHT_REFUND_OPERATIONS, UnavailableFlightNotificationWriter, UnavailableFlightRefundOperations,
  FLIGHT_MODIFICATION_FUNDING, UnavailableFlightModificationFunding,
} from './settlement-contracts';

/**
 * The two ports Flights needs, supplied by the integration layer: providers for `FLIGHT_NOTIFICATION_WRITER` and
 * `FLIGHT_REFUND_OPERATIONS`, plus any modules those providers resolve from.
 */
export interface FlightIntegrationPorts {
  readonly imports: NonNullable<ModuleMetadata['imports']>;
  readonly notificationWriter: Provider;
  readonly refunds: Provider;
  readonly modificationMaintenanceIntervalMs?: number;
  readonly modificationFunding?: Provider;
  readonly modificationApiEnabled?: boolean;
  readonly modificationSubmission?: Provider;
}

/** Fail-closed ports: confirmations, provider cancellations, refunds and schedule notices return 503 instead of skipping a step. */
const unavailablePorts: FlightIntegrationPorts = {
  imports: [],
  notificationWriter: { provide: FLIGHT_NOTIFICATION_WRITER, useClass: UnavailableFlightNotificationWriter },
  refunds: { provide: FLIGHT_REFUND_OPERATIONS, useClass: UnavailableFlightRefundOperations },
};

/** Flights reuse the application's single Accounts registration (guards, eligibility) and the reference airports. */
@Module({})
export class FlightsModule {
  /** The application registration until the integration layer composes the real Payments and Shared ports. */
  static register(accounts: DynamicModule): DynamicModule {
    return FlightsModule.compose(accounts, unavailablePorts);
  }

  /** The module with explicit integration ports; the integration layer and tests use this. */
  static compose(accounts: DynamicModule, ports: FlightIntegrationPorts): DynamicModule {
    return {
      module: FlightsModule,
      imports: [MongooseModule.forFeature(flightDefinitions), accounts, ReferenceModule, SharedModule, ...ports.imports],
      controllers: [AirlinesController, AirportsController, FlightsController, FlightBookingsController, FlightModificationController],
      providers: [
        AirlinesService, FlightsService, FlightSearchService, FlightBookingPresenter, FlightHoldsService, FlightLifecycleService, FlightBookingReadsService,
        FlightRequestKeys, FlightSeatsService, FlightPaymentOperations, FlightAccountLifecycleService, OptionalActorGuard, AirlineMediaProvider, ports.notificationWriter, ports.refunds,
        { provide: FLIGHT_PAYMENT_BOOKING_SOURCE, useExisting: FlightPaymentOperations },
        FlightModificationMaintenanceWorker, FlightModificationSettlementService, FlightModificationApiService,
        { provide: FLIGHT_MODIFICATION_API_ENABLED, useValue: ports.modificationApiEnabled === true },
        ports.modificationSubmission ?? { provide: FLIGHT_MODIFICATION_PAYMENT_SUBMISSION, useClass: UnavailableModificationSubmission },
        ports.modificationFunding ?? { provide: FLIGHT_MODIFICATION_FUNDING, useClass: UnavailableFlightModificationFunding },
        { provide: FLIGHT_MODIFICATION_MAINTENANCE_INTERVAL, useValue: ports.modificationMaintenanceIntervalMs ?? 0 },
      ],
      // PAY-01/02/03 use the payment source; ACC-12/15/16/17 use the account lifecycle port; ITN-26 uses the flight search.
      exports: [FLIGHT_PAYMENT_BOOKING_SOURCE, FlightModificationSettlementService, FlightLifecycleService, FlightAccountLifecycleService, FlightSearchService, AirlineMediaProvider],
    };
  }
}
