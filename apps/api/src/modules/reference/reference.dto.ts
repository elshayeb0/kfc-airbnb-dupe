import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const referenceKinds = ['countries', 'cities', 'airports', 'attractions', 'currencies'] as const;
export type ReferenceKind = typeof referenceKinds[number];

export class ReferenceKindParams {
  @ApiProperty({ enum: referenceKinds })
  @IsIn(referenceKinds)
  kind!: ReferenceKind;
}

export class ReferencePageQuery {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 214748364, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(214748364)
  page?: number;
}

export class ReferenceItem {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() countryCode?: string;
  @ApiPropertyOptional() cityId?: string;
  @ApiPropertyOptional() timeZone?: string;
  @ApiPropertyOptional() currencyCode?: string;
}

export class ReferencePage {
  @ApiProperty({ type: [ReferenceItem] }) items!: ReferenceItem[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: number;
  @ApiProperty({ minimum: 0 }) total!: number;
}
