import { PLATFORM_CURRENCY } from '../../platform/money';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsIn, IsString, Matches } from 'class-validator';
import { linkedBookingKinds, type LinkedBookingKind, type LinkedBookingStatus } from './booking-link.rules';

function lowercaseId({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.toLowerCase() : value;
}

/** ITN-27: body of POST /api/itineraries/:id/bookings (the reserved BookingLink shape). Ownership and state are checked by the owning operation. */
export class CreateBookingLinkDto {
  @ApiProperty({ enum: linkedBookingKinds }) @IsIn(linkedBookingKinds) bookingKind!: LinkedBookingKind;
  @ApiProperty({ pattern: '^[a-f0-9]{24}$', description: 'One of your own Confirmed or Completed bookings of that kind' }) @Transform(lowercaseId) @IsString() @Matches(/^[a-f0-9]{24}$/) bookingId!: string;
  @ApiProperty({ pattern: '^[a-f0-9]{24}$', description: 'A day of this itinerary' }) @Transform(lowercaseId) @IsString() @Matches(/^[a-f0-9]{24}$/) dayId!: string;
}

/** ITN-27: path of DELETE /api/itineraries/:id/bookings/:linkId. */
export class ItineraryBookingLinkParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) linkId!: string;
}

/** ITN-27: Swagger shape of one booking link with the owner's current booking facts. */
export class BookingLinkDto {
  @ApiProperty() id!: string;
  @ApiProperty() itineraryId!: string;
  @ApiProperty() dayId!: string;
  @ApiProperty({ enum: linkedBookingKinds }) bookingKind!: LinkedBookingKind;
  @ApiProperty() bookingId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'FLT-/HTL- reference from the owning domain' }) bookingReference!: string | null;
  @ApiProperty({ enum: ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'], description: 'Current status reported by Flights or Hotels' }) bookingStatus!: LinkedBookingStatus;
  @ApiProperty({ example: '200.00', description: 'Current budget cost in EGP: total charged, minus successful refunds after cancellation' }) amount!: string;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ description: 'True for Confirmed or Completed bookings, and Cancelled bookings with an outstanding retained cost' }) countsInBudget!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

/** ITN-27: Swagger shape of a page of booking links. */
export class BookingLinkPageDto {
  @ApiProperty({ type: [BookingLinkDto] }) items!: BookingLinkDto[];
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty() total!: number;
}
