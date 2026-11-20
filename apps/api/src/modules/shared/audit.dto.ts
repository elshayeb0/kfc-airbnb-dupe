import { Type } from 'class-transformer';
import { IsISO8601, IsInt, IsMongoId, IsString, Matches, Max, Min, MinLength, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AuditQueryDto {
  @ApiPropertyOptional() @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
  @ApiPropertyOptional() @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined) @IsMongoId() actorId?: string;
  @ApiPropertyOptional() @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined) @IsString() @MinLength(1) action?: string;
  @ApiPropertyOptional() @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined) @IsISO8601({ strict: true }) @Matches(/Z$/) from?: string;
  @ApiPropertyOptional() @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined) @IsISO8601({ strict: true }) @Matches(/Z$/) to?: string;
}
export class AuditDto {
  @ApiProperty() id!: string;
  @ApiProperty() actorId!: string;
  @ApiProperty() action!: string;
  @ApiProperty() targetKind!: string;
  @ApiProperty() targetId!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() occurredAt!: Date;
  @ApiProperty() correlationId!: string;
}
export class AuditPageDto {
  @ApiProperty({ type: [AuditDto] }) items!: AuditDto[];
  @ApiProperty() page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: number;
  @ApiProperty() total!: number;
}
