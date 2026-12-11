import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { runDatabaseTransaction, type TransactionScope } from '../../database/transaction';
import { FlightAccountLifecycleService } from '../flights/flight-account-lifecycle.service';
import { HotelAccountLifecycleService } from '../hotels/hotel-account-lifecycle.service';
import { PAYMENT_REVENUE_READER, type BookingCashFact, type PaymentRevenueReader } from '../payments/payment.contracts';
import { AccountsService } from './accounts.service';
import { parseAnalyticsQuery, providerRevenuePage, type AnalyticsRequest, type AttributedCashFact, type ProviderRevenuePage } from './admin-analytics';
import type { BookingProvider, BookingProviderReader } from './booking-lifecycle.contracts';

/**
 * BON-01: administrator provider analytics, composed in the Accounts lifecycle module that already imports Flights,
 * Hotels and Payments (no new module edge, no cycle). Cash basis over inclusive UTC calendar days: Payments supplies
 * per-booking cash facts, Flights and Hotels attribute each booking to its provider, and the pure rule groups and pages.
 * The administrator is rechecked in the same snapshot transaction as the reads, for HTTP and programmatic callers.
 */
@Injectable()
export class AdminAnalyticsWorkflow {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly accounts: AccountsService,
    private readonly flights: FlightAccountLifecycleService,
    private readonly hotels: HotelAccountLifecycleService,
    @Inject(PAYMENT_REVENUE_READER) private readonly payments: PaymentRevenueReader,
  ) {}

  /** BON-01 (GET /admin/analytics): one page of ten providers by net revenue for the requested period. */
  async providerRevenue(actorId: string, input: unknown): Promise<ProviderRevenuePage> {
    const request: AnalyticsRequest = parseAnalyticsQuery(input);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ProviderRevenuePage> => {
      await this.accounts.requireAdministrator(actorId, scope);
      const facts: readonly BookingCashFact[] = await this.payments.readBookingCashFacts({ fromInclusive: request.fromInclusive, toExclusive: request.toExclusive }, scope);
      const flightFacts: readonly AttributedCashFact[] = await attributeFlights(facts, this.flights, scope);
      const hotelFacts: readonly AttributedCashFact[] = await attribute(facts, 'Hotel', this.hotels, scope);
      return providerRevenuePage([...flightFacts, ...hotelFacts], request.page);
    });
  }
}

/** BON-01: attach each booking's provider from its owning domain; reads run sequentially in the shared transaction. */
async function attribute(facts: readonly BookingCashFact[], bookingKind: 'Flight' | 'Hotel', owner: BookingProviderReader, scope: TransactionScope): Promise<readonly AttributedCashFact[]> {
  const own: readonly BookingCashFact[] = facts.filter((fact: BookingCashFact): boolean => fact.bookingKind === bookingKind);
  const providers: readonly BookingProvider[] = await owner.readBookingProviders(own.map((fact: BookingCashFact): string => fact.bookingId), scope);
  const byBooking: ReadonlyMap<string, BookingProvider> = new Map(providers.map((provider: BookingProvider): [string, BookingProvider] => [provider.bookingId, provider]));
  return own.map((fact: BookingCashFact): AttributedCashFact => {
    const provider: BookingProvider | undefined = byBooking.get(fact.bookingId);
    if (provider === undefined) throw new Error(`No provider attribution for ${bookingKind} booking ${fact.bookingId}`);
    return { kind: bookingKind === 'Flight' ? 'Airline' : 'Hotel', provider, succeededUsdMinor: fact.succeededUsdMinor, refundedUsdMinor: fact.refundedUsdMinor, paymentSucceededInPeriod: fact.paymentSucceededInPeriod };
  });
}

/** Separate original capture attribution from additional capture attribution. */
async function attributeFlights(facts: readonly BookingCashFact[], owner: FlightAccountLifecycleService, scope: TransactionScope): Promise<readonly AttributedCashFact[]> {
  const original = await attribute(facts.filter(fact => !fact.modificationId), 'Flight', owner, scope);
  const adjustments = facts.filter((fact): fact is BookingCashFact & { readonly modificationId: string } => fact.bookingKind === 'Flight' && typeof fact.modificationId === 'string');
  const providers = await owner.readModificationCashProviders(adjustments, scope);
  return [...original, ...adjustments.map((fact): AttributedCashFact => {
    const provider = providers.get(fact.modificationId);
    if (!provider) throw new Error('Missing modification cash attribution');
    return { kind: 'Airline', provider, succeededUsdMinor: fact.succeededUsdMinor, refundedUsdMinor: fact.refundedUsdMinor, paymentSucceededInPeriod: fact.paymentSucceededInPeriod };
  })];
}
