import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { TransactionScope } from './database/transaction';
import type { FlightModificationFunding } from './modules/flights/settlement-contracts';
import { ModificationFundingService, type ModificationFundingRequest, type PreparedModificationPayment, type ReservedFareRefund, type AdjustedCancellationRequest } from './modules/payments/modification-funding.service';

/** Resolve the one Payments owner without a circular feature-module import. */
@Injectable()
export class AppModificationFundingAdapter implements FlightModificationFunding {
  constructor(private readonly modules: ModuleRef) {}
  guardEqualFare(request: ModificationFundingRequest, scope: TransactionScope): Promise<void> {
    return this.modules.get(ModificationFundingService, { strict: false }).guardEqualFare(request, scope);
  }
  prepareAdditionalPayment(request: ModificationFundingRequest, scope: TransactionScope): Promise<PreparedModificationPayment> {
    return this.modules.get(ModificationFundingService, { strict: false }).prepareAdditionalPayment(request, scope);
  }
  reserveAdjustedCancellation(request: AdjustedCancellationRequest, scope: TransactionScope): Promise<readonly ReservedFareRefund[]> {
    return this.modules.get(ModificationFundingService, { strict: false }).reserveAdjustedCancellation(request, scope);
  }
  reserveFareDifference(request: ModificationFundingRequest, scope: TransactionScope): Promise<readonly ReservedFareRefund[]> {
    return this.modules.get(ModificationFundingService, { strict: false }).reserveFareDifference(request, scope);
  }
}
