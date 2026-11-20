import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsDefined, IsInt, IsNotEmpty, IsString, Matches, Max, Min, ValidateNested } from 'class-validator';
import { HotelPoliciesView, HotelView, IsLocalDate, RoomView } from './hotels.dto';

const OBJECT_ID: RegExp = /^[a-fA-F0-9]{24}$/;
export const bookingStatuses = ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'] as const;
export type BookingStatus = typeof bookingStatuses[number];

/** HTL-16: guests assigned to one selected room. */
export class RoomGuestSelectionDto {
  @ApiProperty() @Matches(OBJECT_ID, { message: 'roomId must be a 24-character id' }) roomId!: string;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) adultCount!: number;
  @ApiProperty({ type: [Number], description: 'Each child age, 0-17' }) @IsArray() @IsInt({ each: true }) @Min(0, { each: true }) @Max(17, { each: true }) childrenAges!: number[];
}

/** HTL-16: one hotel, one half-open stay [checkInDate, checkOutDate) and one or more rooms. */
export class HotelSelectionDto {
  @ApiProperty() @Matches(OBJECT_ID, { message: 'hotelId must be a 24-character id' }) hotelId!: string;
  @ApiProperty({ example: '2030-02-02' }) @IsLocalDate() checkInDate!: string;
  @ApiProperty({ example: '2030-02-04', description: 'Checkout date, excluded from the stay' }) @IsLocalDate() checkOutDate!: string;
  @ApiProperty({ type: [RoomGuestSelectionDto] }) @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => RoomGuestSelectionDto) rooms!: RoomGuestSelectionDto[];
}

/** HTL-18: hold the previewed selection; the fingerprint proves the traveller saw the current facts. */
export class HotelHoldDto {
  @ApiProperty({ type: HotelSelectionDto }) @IsDefined() @ValidateNested() @Type(() => HotelSelectionDto) selection!: HotelSelectionDto;
  @ApiProperty({ description: 'The fingerprint returned by the preview' }) @IsString() @IsNotEmpty() expectedPreviewFingerprint!: string;
}

/** HTL-16: one priced room in a preview or reservation. */
export class RoomQuoteView {
  @ApiProperty({ type: RoomView }) room!: RoomView;
  @ApiProperty() adultCount!: number;
  @ApiProperty({ type: [Number] }) childrenAges!: number[];
  @ApiProperty({ minimum: 1 }) nightCount!: number;
  @ApiProperty({ description: 'USD cents' }) nightlyPriceUsdMinor!: number;
  @ApiProperty({ description: 'USD cents' }) stayTotalUsdMinor!: number;
}

/** HTL-16/PAY-02: a non-reserving preview; nothing is held until POST /hotel-bookings. */
export class HotelPreviewView {
  @ApiProperty({ type: HotelSelectionDto }) selection!: HotelSelectionDto;
  @ApiProperty({ type: [RoomQuoteView] }) rooms!: RoomQuoteView[];
  @ApiProperty({ description: 'USD cents' }) totalUsdMinor!: number;
  @ApiProperty({ enum: ['USD'] }) currency!: 'USD';
  @ApiProperty({ type: HotelPoliciesView }) policies!: HotelPoliciesView;
  @ApiProperty() fingerprint!: string;
  @ApiProperty({ description: 'ISO instant' }) computedAt!: string;
  @ApiProperty({ enum: [false] }) reservesInventory!: false;
}

/** Public attribution of the booking owner. */
export class AuthorView {
  @ApiProperty({ type: String, nullable: true }) id!: string | null;
  @ApiProperty() name!: string;
}

/** Shared booking summary fields (catalog BookingSummary). */
export class BookingSummaryView {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['Hotel'] }) kind!: 'Hotel';
  @ApiProperty({ type: String, nullable: true, description: 'Only confirmed bookings have a reference' }) reference!: string | null;
  @ApiProperty({ type: AuthorView }) owner!: AuthorView;
  @ApiProperty() providerName!: string;
  @ApiProperty() travelStartDate!: string;
  @ApiProperty() travelEndDate!: string;
  @ApiProperty({ description: 'USD cents' }) totalUsdMinor!: number;
  @ApiProperty({ enum: ['USD'] }) currency!: 'USD';
  @ApiProperty({ enum: bookingStatuses }) status!: BookingStatus;
  @ApiProperty({ type: String, nullable: true, description: 'ISO instant; set while payment is pending' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) invalidationReason!: string | null;
  @ApiProperty({ type: Object, nullable: true, description: 'Refunds arrive with HTL-SERVICE/PAY-SETTLE' }) refund!: null;
}

/** HTL-16/18: a hotel reservation with its accepted room and policy snapshots. */
export class HotelBookingView {
  @ApiProperty({ type: BookingSummaryView }) summary!: BookingSummaryView;
  @ApiProperty({ type: HotelView }) hotel!: HotelView;
  @ApiProperty() checkInDate!: string;
  @ApiProperty() checkOutDate!: string;
  @ApiProperty({ type: [RoomQuoteView] }) rooms!: RoomQuoteView[];
  @ApiProperty({ type: HotelPoliciesView }) policies!: HotelPoliciesView;
  @ApiProperty({ type: String, nullable: true }) policyAcceptedAt!: string | null;
  @ApiProperty({ type: Object, nullable: true, description: 'Cancellation arrives with HTL-SERVICE' }) cancellation!: null;
}
