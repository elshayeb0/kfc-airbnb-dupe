import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { Equals, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import {
  MAX_MODERATION_REASON_LENGTH, moderationTargetKinds, reportStatuses, resolutions,
  type ModerationTargetKind, type ReportStatus, type Resolution,
} from './moderation-rules';
import { maximumFeedPage } from './post.dto';

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

const reasonMessage: string = `Keep the reason to ${MAX_MODERATION_REASON_LENGTH} characters`;

/** GEN-09/10: query of GET /api/admin/reports; Open is the default status, and a target filter needs both fields. */
export class ReportQueryDto {
  @ApiPropertyOptional({ enum: reportStatuses, default: 'Open' }) @ValidateIf(isSupplied) @IsIn(reportStatuses) status?: ReportStatus;
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumFeedPage }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumFeedPage) page?: number;
  @ApiPropertyOptional({ enum: moderationTargetKinds, description: 'With targetId: only the reports on that item' }) @ValidateIf(isSupplied) @IsIn(moderationTargetKinds) targetKind?: ModerationTargetKind;
  @ApiPropertyOptional({ pattern: '^[a-fA-F0-9]{24}$', description: 'With targetKind: only the reports on that item, even if it was deleted' }) @ValidateIf(isSupplied) @Matches(/^[a-fA-F0-9]{24}$/) targetId?: string;
}

export class ReportIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}

/** GEN-10: body of PATCH /api/admin/reports/:id. */
export class ReportResolveDto {
  @ApiProperty({ enum: resolutions }) @IsIn(resolutions) resolution!: Resolution;
  @ApiProperty({ minLength: 1, maxLength: MAX_MODERATION_REASON_LENGTH }) @Transform(trimText) @IsString() @MinLength(1, { message: 'Give a reason' }) @MaxLength(MAX_MODERATION_REASON_LENGTH, { message: reasonMessage }) reason!: string;
}

/** GEN-10: path of the /api/admin/content/:type/:id routes. */
export class ContentParamDto {
  @ApiProperty({ enum: moderationTargetKinds }) @IsIn(moderationTargetKinds) type!: ModerationTargetKind;
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}

/** GEN-10: body of direct hide and delete; both need explicit confirmation and a reason for the audit record. */
export class ReasonActionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
  @ApiProperty({ minLength: 1, maxLength: MAX_MODERATION_REASON_LENGTH }) @Transform(trimText) @IsString() @MinLength(1, { message: 'Give a reason' }) @MaxLength(MAX_MODERATION_REASON_LENGTH, { message: reasonMessage }) reason!: string;
}
