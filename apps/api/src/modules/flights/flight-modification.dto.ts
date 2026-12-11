import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsMongoId, Max, Min } from 'class-validator';
import type { SegmentQuoteView } from './flight-booking.presenter';
import type { TierView } from './flights.rules';
import { FlightSegmentQuoteDto } from './flight-booking-views.dto';
import { CancellationPolicyViewDto } from './flights.dto';

/** FLT-27 preview: the owner, passengers, route, cabin and monetary amounts are derived on the server. */
export class FlightModificationQuoteInputDto {
  @ApiProperty({ minimum: 0, maximum: 1 }) @IsInt() @Min(0) @Max(1) segmentIndex!: number;
  @ApiProperty() @IsMongoId() replacementFlightId!: string;
}

export class FlightModificationQuoteDto {
  @ApiProperty() bookingId!: string;
  @ApiProperty() bookingRevision!: number;
  @ApiProperty() segmentIndex!: number;
  @ApiProperty() originalFlightId!: string;
  @ApiProperty({ type: FlightSegmentQuoteDto }) replacement!: FlightSegmentQuoteDto;
  @ApiProperty({ description: 'Original booking total in USD cents' }) originalTotalUsdMinor!: number;
  @ApiProperty({ description: 'New total in USD cents, preserving unchanged legs' }) replacementTotalUsdMinor!: number;
  @ApiProperty({ description: 'Signed price difference in USD cents' }) differenceUsdMinor!: number;
  @ApiProperty() additionalPaymentUsdMinor!: number;
  @ApiProperty({ description: 'Proposed price-difference refund, not yet a refund obligation' }) refundUsdMinor!: number;
  @ApiProperty({ enum: ['USD'] }) currency!: 'USD';
  @ApiProperty({ type: CancellationPolicyViewDto, description: 'Effective whole-booking cancellation policy after the replacement. Return-leg changes preserve the accepted outbound policy.' }) replacementCancellationPolicy!: CancellationPolicyViewDto;
  @ApiProperty() fingerprint!: string;
  @ApiProperty() computedAt!: string;
  @ApiProperty({ enum: [false] }) reservesInventory!: false;
}

/** Runtime domain view (Swagger classes describe the serialized representation). */
export interface FlightModificationQuoteView extends Omit<FlightModificationQuoteDto, 'replacement' | 'replacementCancellationPolicy'> {
  readonly replacement: SegmentQuoteView;
  readonly replacementCancellationPolicy: { readonly version: number; readonly tiers: readonly TierView[] };
}
