import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min, ValidateIf } from 'class-validator';
import type { NotificationView, NotificationViewKind } from './shared.contracts';

const maximumPage: number = Number.MAX_SAFE_INTEGER;
const viewKinds: readonly NotificationViewKind[] = ['BookingConfirmed', 'BookingCancelled', 'RefundStatus', 'FlightScheduleChanged', 'FlightBookingModified', 'AccountStatusChanged', 'ProviderStatusChanged'];
const viewSubjectKinds: readonly NotificationView['subjectKind'][] = ['FlightBooking', 'HotelBooking', 'Flight', 'Account', 'Airline', 'Hotel'];

function isSupplied(_object: object, value: unknown): boolean {
    return value !== undefined;
}

/** Catalog `PageQuery`: an optional 1-based page; no other query fields. */
export class NotificationPageQueryDto {
    @ApiPropertyOptional({ type: Number, minimum: 1 }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumPage) page?: number;
}

/** Swagger documentation of catalog `Notification`. */
export class NotificationDto {
    @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) id!: string;
    @ApiProperty({ enum: viewKinds }) kind!: NotificationViewKind;
    @ApiProperty({ enum: viewSubjectKinds }) subjectKind!: NotificationView['subjectKind'];
    @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) subjectId!: string;
    @ApiProperty({ minLength: 1, description: 'Plain-text sentence rendered from the stored typed message' }) message!: string;
    @ApiProperty({ format: 'date-time' }) createdAt!: string;
    @ApiProperty({ type: String, format: 'date-time', nullable: true }) readAt!: string | null;
}

/** Swagger documentation of catalog `NotificationPage`. */
export class NotificationPageDto {
    @ApiProperty({ type: [NotificationDto] }) items!: NotificationDto[];
    @ApiProperty({ minimum: 1 }) page!: number;
    @ApiProperty({ enum: [10] }) pageSize!: 10;
    @ApiProperty({ minimum: 0 }) total!: number;
}

/** Swagger documentation of catalog `Unread`. */
export class UnreadDto {
    @ApiProperty({ minimum: 0 }) unreadCount!: number;
}
