
import { Type } from 'class-transformer';
import {
  IsISO8601,
  IsIn,
  IsInt,
  IsMongoId,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { auditActions, auditTargetKinds } from './shared.types';

export class AuditQueryDto {
  @ApiPropertyOptional()
  @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  page?: number;

  @ApiPropertyOptional()
  @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined)
  @IsMongoId()
  actorId?: string;

  @ApiPropertyOptional({ enum: auditActions })
  @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined)
  @IsIn([...auditActions])
  action?: string;

  @ApiPropertyOptional({ enum: auditTargetKinds })
  @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined)
  @IsIn([...auditTargetKinds])
  targetKind?: string;

  @ApiPropertyOptional()
  @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/Z$/)
  from?: string;

  @ApiPropertyOptional()
  @ValidateIf((_object: AuditQueryDto, value: unknown): boolean => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/Z$/)
  to?: string;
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
