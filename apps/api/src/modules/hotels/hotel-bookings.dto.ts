import { PLATFORM_CURRENCY } from '../../platform/money';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMinSize, Equals, IsArray, IsDefined, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { BookingRefundSummaryDto, RefundDto } from '../payments/payments.dto';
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
  @ApiProperty({ description: 'EGP cents' }) nightlyPriceMinor!: number;
  @ApiProperty({ description: 'EGP cents' }) stayTotalMinor!: number;
}

/** HTL-16/PAY-02: a non-reserving preview; nothing is held until POST /hotel-bookings. */
export class HotelPreviewView {
  @ApiProperty({ type: HotelSelectionDto }) selection!: HotelSelectionDto;
  @ApiProperty({ type: [RoomQuoteView] }) rooms!: RoomQuoteView[];
  @ApiProperty({ description: 'EGP cents' }) totalMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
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
  @ApiProperty({ description: 'EGP cents' }) totalMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: bookingStatuses }) status!: BookingStatus;
  @ApiProperty({ type: String, nullable: true, description: 'ISO instant; set while payment is pending' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) invalidationReason!: string | null;
  @ApiProperty({ type: RefundDto, nullable: true }) refund!: (Omit<RefundDto, 'updatedAt'> & { updatedAt: string }) | null;
  @ApiPropertyOptional({ type: BookingRefundSummaryDto, description: 'Aggregate refund obligations when applicable; absent for ordinary hotel bookings' }) refundSummary?: BookingRefundSummaryDto;
}

/** HTL-21: how and when a reservation was cancelled, with the refund amount frozen at that moment. */
export class BookingCancellationView {
  @ApiProperty({ enum: ['User', 'Provider'] }) cause!: 'User' | 'Provider';
  @ApiProperty({ description: 'EGP cents' }) refundMinor!: number;
  @ApiProperty({ description: 'ISO instant' }) occurredAt!: string;
}

/** HTL-21: confirm a whole-reservation cancellation against the quote the owner saw. */
export class HotelCancellationConfirmDto {
  @ApiProperty({ enum: [true], description: 'Must be exactly true' }) @Equals(true) confirmed!: true;
  @ApiProperty({ description: 'The fingerprint returned by GET /hotel-bookings/:id/cancellation-quote' }) @IsString() @IsNotEmpty() quoteFingerprint!: string;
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
  @ApiProperty({ type: BookingCancellationView, nullable: true }) cancellation!: BookingCancellationView | null;
}

export const bookingGroups = ['Upcoming', 'Past', 'Cancelled', 'PendingPayment', 'Expired'] as const;
export type BookingGroupName = typeof bookingGroups[number];

/** HTL-20/22: page of ten reservations, optionally one group. */
export class BookingListQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
  @ApiPropertyOptional({ enum: bookingGroups, description: 'Without a group, every reservation is listed' }) @IsOptional() @IsIn(bookingGroups) group?: BookingGroupName;
}

/** HTL-24: page of ten. */
export class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
}

/** HTL-20/22: ten reservations per page. */
export class HotelBookingPage {
  @ApiProperty({ type: [HotelBookingView] }) items!: HotelBookingView[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0 }) total!: number;
}

/** HTL-21: refund the owner would receive if they cancelled now. */
export class CancellationQuoteView {
  @ApiProperty() bookingId!: string;
  @ApiProperty({ enum: bookingStatuses }) status!: BookingStatus;
  @ApiProperty({ description: 'EGP cents, from the accepted tiers on the full total' }) refundMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty() policyVersion!: number;
  @ApiProperty({ description: 'ISO instant: start of the local check-in date' }) eligibleUntil!: string;
  @ApiProperty() fingerprint!: string;
  @ApiProperty({ description: 'ISO instant' }) computedAt!: string;
}

/** HTL-23: one rating 1-5 with an optional plain-text review. */
export class ReviewInputDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) rating!: number;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) body?: string;
}

/** HTL-23: edit rating and/or text; at least one field. */
export class ReviewPatchDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) rating?: number;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) body?: string;
}

/** HTL-23: destructive review deletion requires explicit confirmation. */
export class ReviewDeleteDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** HTL-26: the hotel reply as shown publicly; the replying moderator is never exposed. */
export class ReviewReplyView {
  @ApiProperty({ minLength: 1, maxLength: 1000 }) body!: string;
  @ApiProperty({ description: 'ISO instant' }) createdAt!: string;
  @ApiProperty({ description: 'ISO instant' }) updatedAt!: string;
}

/**
 * HTL-26: reply input. Normalization is explicit: leading and trailing whitespace is trimmed before validation,
 * and the trimmed text is what is validated (1-1000 characters), fingerprinted, stored and returned.
 */
export class ReplyInputDto {
  @ApiProperty({ minLength: 1, maxLength: 1000, description: 'Plain text; surrounding whitespace is trimmed' })
  @Transform(({ value }: { value: unknown }): unknown => typeof value === 'string' ? value.trim() : value)
  @IsString() @IsNotEmpty() @MaxLength(1000) body!: string;
}

/** HTL-23/24/26: a review as shown publicly, with the hotel's reply when there is one. */
export class ReviewView {
  @ApiProperty() id!: string;
  @ApiProperty() hotelId!: string;
  @ApiProperty() bookingId!: string;
  @ApiProperty({ type: AuthorView }) author!: AuthorView;
  @ApiProperty({ minimum: 1, maximum: 5 }) rating!: number;
  @ApiPropertyOptional({ maxLength: 1000 }) body?: string;
  @ApiProperty({ type: ReviewReplyView, nullable: true, description: 'HTL-26: the hotel reply, attributed to the hotel' }) reply!: ReviewReplyView | null;
  @ApiProperty({ description: 'ISO instant' }) createdAt!: string;
  @ApiProperty({ description: 'ISO instant' }) updatedAt!: string;
}

/** HTL-24: ten reviews per page, newest first. */
export class ReviewPage {
  @ApiProperty({ type: [ReviewView] }) items!: ReviewView[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0 }) total!: number;
}
