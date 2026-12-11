import { PLATFORM_CURRENCY } from '../../platform/money';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Equals, IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import type { BaggagePolicySnapshot, CancellationPolicySnapshot, HotelPolicySnapshot, PolicyTier } from './payment-booking-source';
import type { BookingPoliciesRead, PaymentRead, PaymentSetup, RefundStatusRead } from './payment.contracts';
import type { PaymentStatusView } from './payment-rules';
import type { BookingKind, RefundStatus } from './payment.types';

const objectIdPattern: RegExp = /^[a-fA-F0-9]{24}$/;
const bookingKinds: readonly BookingKind[] = ['Flight', 'Hotel'];
const paymentStatuses: readonly PaymentStatusView[] = ['Pending', 'Processing', 'Succeeded', 'Failed', 'Cancelled'];

/** Catalog `Post/Getapibookingstypeid...Params`. */
export class BookingParamsDto {
  @ApiProperty({ enum: bookingKinds }) @IsIn(bookingKinds) type!: BookingKind;
  @ApiProperty({ pattern: objectIdPattern.source }) @Matches(objectIdPattern) id!: string;
}
export class PaymentParamsDto {
  @ApiProperty({ pattern: objectIdPattern.source }) @Matches(objectIdPattern) id!: string;
}
/** Catalog `PaymentCreate`: the client names the booking only; amount, owner and deadline are server-derived. */
export class PaymentCreateDto {
  @ApiProperty({ enum: bookingKinds }) @IsIn(bookingKinds) bookingKind!: BookingKind;
  @ApiProperty({ pattern: objectIdPattern.source }) @Matches(objectIdPattern) bookingId!: string;
}
/** Catalog `PolicyAccept`. */
export class PolicyAcceptDto {
  @ApiProperty({ enum: [true], description: 'Must be exactly true (acceptance checkbox)' }) @Equals(true) accepted!: true;
  @ApiProperty({ minLength: 1, maxLength: 250, description: 'policyFingerprint returned by GET policies' }) @IsString() @MinLength(1) @MaxLength(250) policyFingerprint!: string;
}
export class EmptyPaymentBodyDto {}

export class PolicyTierDto implements PolicyTier {
  @ApiProperty({ minimum: 0 }) daysBefore!: number;
  @ApiProperty({ minimum: 0, maximum: 100 }) refundPercentage!: number;
}
export class CancellationPolicyDto implements CancellationPolicySnapshot {
  @ApiProperty({ minimum: 0 }) version!: number;
  @ApiProperty({ type: [PolicyTierDto] }) tiers!: PolicyTierDto[];
}
export class BaggagePolicyDto implements BaggagePolicySnapshot {
  @ApiProperty({ minimum: 0 }) version!: number;
  @ApiProperty({ minimum: 1, description: 'EGP minor units' }) extraBagUnitPriceMinor!: number;
  @ApiProperty({ minimum: 0 }) maxExtraBagCount!: number;
}
export class HotelPoliciesDto implements HotelPolicySnapshot {
  @ApiProperty({ minimum: 0 }) version!: number;
  @ApiProperty({ example: 'Africa/Cairo' }) timeZone!: string;
  @ApiProperty({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }) checkInTime!: string;
  @ApiProperty({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }) checkOutTime!: string;
  @ApiProperty({ type: [PolicyTierDto] }) tiers!: PolicyTierDto[];
}
export class BookingPoliciesDto implements BookingPoliciesRead {
  @ApiProperty({ enum: bookingKinds }) bookingKind!: BookingKind;
  @ApiProperty() bookingId!: string;
  @ApiProperty({ minimum: 0 }) version!: number;
  @ApiProperty({ description: 'Echo this value when accepting the policies' }) policyFingerprint!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) acceptedAt!: string | null;
  @ApiPropertyOptional({ type: CancellationPolicyDto, description: 'Flight bookings only' }) flightPolicy?: CancellationPolicyDto;
  @ApiPropertyOptional({ type: [BaggagePolicyDto], description: 'Flight bookings only, one per leg' }) baggagePolicies?: BaggagePolicyDto[];
  @ApiPropertyOptional({ type: HotelPoliciesDto, description: 'Hotel bookings only' }) hotelPolicy?: HotelPoliciesDto;
}
/** Catalog `Payment`: no card data and no client secret. */
export class PaymentDto implements PaymentRead {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: bookingKinds }) bookingKind!: BookingKind;
  @ApiProperty() bookingId!: string;
  @ApiProperty({ type: String, nullable: true }) stripePaymentId!: string | null;
  @ApiProperty({ minimum: 1, description: 'EGP minor units' }) amountMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: paymentStatuses }) status!: PaymentStatusView;
  @ApiProperty({ type: String, format: 'date-time', description: 'Original hold deadline; never extended by retries' }) holdExpiresAt!: Date;
}
/** Catalog `PaymentSession`: the client secret is transient, returned with Cache-Control: no-store. */
export class PaymentSessionDto implements PaymentSetup {
  @ApiProperty({ type: PaymentDto }) payment!: PaymentDto;
  @ApiProperty({ description: 'Use with Stripe Elements in the browser; never stored or logged by the API' }) clientSecret!: string;
}
export class FieldErrorDto {
  @ApiProperty() field!: string;
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
}
/** Catalog `Error`. */
export class ErrorResponseDto {
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
  @ApiProperty() requestId!: string;
  @ApiPropertyOptional({ type: [String] }) details?: string[];
  @ApiPropertyOptional({ type: [FieldErrorDto] }) fieldErrors?: FieldErrorDto[];
}
export class RefundParamsDto {
  @ApiProperty({ pattern: objectIdPattern.source }) @Matches(objectIdPattern) id!: string;
}
/** Catalog `Refund`: status reflects the verified provider result. */
export class RefundDto implements RefundStatusRead {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: bookingKinds }) bookingKind!: BookingKind;
  @ApiProperty() bookingId!: string;
  @ApiProperty({ minimum: 1, description: 'EGP minor units' }) amountMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: ['Pending', 'Refunded', 'Failed'] }) status!: RefundStatus;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}
/** Aggregated obligations, not addressable by the individual-refund endpoint. */
export class BookingRefundSummaryDto {
  @ApiProperty({ minimum: 1 }) amountMinor!: number;
  @ApiProperty({ minimum: 0 }) refundedMinor!: number;
  @ApiProperty({ minimum: 0 }) pendingMinor!: number;
  @ApiProperty({ minimum: 0 }) failedMinor!: number;
  @ApiProperty({ minimum: 1 }) count!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: ['Pending', 'Refunded', 'Failed'] }) status!: RefundStatus;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
}
/** Catalog `WebhookAccepted`. */
export class WebhookAcceptedDto {
  @ApiProperty({ enum: [true] }) received!: true;
}
