import { ApiProperty } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { MAX_REPORT_REASON_LENGTH } from './post-rules';
import { reportTargetKinds, type ReportTargetKind } from './report-creation-rules';

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** GEN-09: body of POST /api/reports; the owning operation repeats the checks and decides target access. */
export class ReportInputDto {
  @ApiProperty({ enum: reportTargetKinds, description: 'Review and Itinerary reports answer 409 until their owners expose a read operation' }) @IsIn(reportTargetKinds) targetKind!: ReportTargetKind;
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) targetId!: string;
  @ApiProperty({ minLength: 1, maxLength: MAX_REPORT_REASON_LENGTH }) @Transform(trimText) @IsString() @MinLength(1, { message: 'Give a reason for the report' }) @MaxLength(MAX_REPORT_REASON_LENGTH, { message: `Keep the reason to ${MAX_REPORT_REASON_LENGTH} characters` }) reason!: string;
}
