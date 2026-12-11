import assert from 'node:assert/strict';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { configureApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { AccountsModule } from '../dist/modules/accounts/accounts.module.js';
import { FlightsModule } from '../dist/modules/flights/flights.module.js';
import { FLIGHT_NOTIFICATION_WRITER, FLIGHT_REFUND_OPERATIONS, FLIGHT_MODIFICATION_FUNDING } from '../dist/modules/flights/settlement-contracts.js';
import { checkRefundInstruction } from '../dist/modules/payments/settlement-rules.js';
import { testEnvironment } from './helpers.mjs';

/*
 * TEST-ONLY STAND-INS for the two ports the integration layer will supply (Shared's NotificationWriter and the Payments
 * refund operations). They record calls in memory and are NOT rolled back with the caller's MongoDB transaction; the real
 * composition of Payments, Shared and Flights is not exercised here.
 */
export function createRecordingPorts() {
  const notices = [];
  const refundRequests = [];
  const payments = new Map();
  const notificationWriter = {
    async append(request, scope) {
      assert.ok(scope, 'notifications must be written in the caller\'s transaction');
      notices.push(request);
      return String(notices.length);
    },
  };
  const refunds = {
    async findSucceededBookingPayment(request, scope) {
      assert.ok(scope, 'the payment lookup must run in the caller\'s transaction');
      assert.equal(request.bookingKind, 'Flight');
      return payments.get(request.bookingId) ?? null;
    },
    async requestRefund(instruction, scope) {
      assert.ok(scope, 'refunds must be requested in the caller\'s transaction');
      const payment = payments.get(instruction.bookingId);
      assert.ok(payment, 'a refund is requested only for a booking with a succeeded payment');
      // PAY-03: the same pure check Payments' requestRefund applies, so an amount Payments would reject fails here too.
      assert.deepEqual(checkRefundInstruction(instruction, payment.amountUsdMinor), { valid: true });
      refundRequests.push(instruction);
      return { refundId: new Types.ObjectId().toHexString(), bookingKind: 'Flight', bookingId: instruction.bookingId, amountUsdMinor: instruction.amountUsdMinor, currency: 'USD', status: 'Pending', reason: instruction.reason, invalidationCause: null, providerStatusVerifiedAt: null };
    },
    async readRefund(request) {
      const found = refundRequests.find(instruction => instruction.bookingId === request.bookingId);
      return found ? { id: 'a'.repeat(24), bookingKind: 'Flight', bookingId: found.bookingId, amountUsdMinor: found.amountUsdMinor, currency: 'USD', status: 'Pending', updatedAt: found.policyBasis.quotedAt } : null;
    },
  };
  /** Payments records one succeeded payment per confirmed booking; tests register it after confirming. */
  const recordPayment = (bookingId, payerId, amountUsdMinor) => payments.set(bookingId, { paymentId: new Types.ObjectId().toHexString(), paymentIntentAttemptId: new Types.ObjectId().toHexString(), payerId, amountUsdMinor, currency: 'USD' });
  // A delegate lets the integration regression attach the real payment-owned
  // funding service to this isolated connection. It otherwise fails closed.
  let funding;
  const modificationFunding = {
    guardEqualFare(request, scope) {
      assert.ok(funding, 'modification funding must be explicitly composed');
      return funding.guardEqualFare(request, scope);
    },
    prepareAdditionalPayment(request, scope) {
      assert.ok(funding, 'modification funding must be explicitly composed');
      return funding.prepareAdditionalPayment(request, scope);
    },
    reserveAdjustedCancellation(request, scope) {
      assert.ok(funding, 'modification funding must be explicitly composed');
      return funding.reserveAdjustedCancellation(request, scope);
    },
    reserveFareDifference(request, scope) {
      assert.ok(funding, 'modification funding must be explicitly composed');
      return funding.reserveFareDifference(request, scope);
    },
  };
  return { notices, refundRequests, notificationWriter, refunds, recordPayment, modificationFunding,
    setModificationFunding(service) { funding = service; } };
}

/** The Flights module composed with the given port stand-ins, on the shared HTTP pipeline. */
export async function createComposedFlightsApp(database, ports) {
  const config = readConfig(testEnvironment(database));
  const accounts = AccountsModule.register(config);
  const flights = FlightsModule.compose(accounts, {
    imports: [],
    notificationWriter: { provide: FLIGHT_NOTIFICATION_WRITER, useValue: ports.notificationWriter },
    refunds: { provide: FLIGHT_REFUND_OPERATIONS, useValue: ports.refunds },
    ...(ports.modificationFunding ? { modificationFunding: { provide: FLIGHT_MODIFICATION_FUNDING, useValue: ports.modificationFunding } } : {}),
  });
  class ComposedFlightsRoot {}
  Module({ imports: [MongooseModule.forRoot(database.uri, { dbName: database.databaseName, autoIndex: false, autoCreate: false }), accounts, flights] })(ComposedFlightsRoot);
  const app = await NestFactory.create(ComposedFlightsRoot, { logger: ['error'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  return app;
}
