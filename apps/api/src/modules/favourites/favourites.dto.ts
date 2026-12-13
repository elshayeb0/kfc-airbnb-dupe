import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Equals, IsIn, IsInt, Matches, Max, Min, ValidateIf } from 'class-validator';
import { favouriteKinds, type FavouriteKind } from './favourite-rules';

const objectIdPattern: RegExp = /^[a-fA-F0-9]{24}$/;

function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

/** Catalog `FavouriteInput`: exactly a kind and a target id; unknown fields are rejected by the global pipe. */
export class FavouriteInputDto {
  @ApiProperty({ enum: favouriteKinds }) @IsIn(favouriteKinds) kind!: FavouriteKind;
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(objectIdPattern, { message: 'targetId must be a 24-character hexadecimal id' }) targetId!: string;
}

/** Catalog `PageQuery`: an optional 1-based page up to the largest safe integer; no other query fields. */
export class FavouritePageQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
}

/** Catalog `DeleteapifavouritesidParams`. */
export class FavouriteIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(objectIdPattern, { message: 'id must be a 24-character hexadecimal id' }) id!: string;
}

/** Catalog `ConfirmedAction`: removal requires `{ "confirmed": true }` and nothing else. */
export class FavouriteRemovalDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** Catalog `Favourite`: the saved target's current public name or title, never a stored copy. */
export class FavouriteDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) id!: string;
  @ApiProperty({ enum: favouriteKinds }) kind!: FavouriteKind;
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) targetId!: string;
  @ApiProperty({ minLength: 1, description: 'Current hotel name or itinerary title' }) title!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

/** Catalog `FavouritePage`. */
export class FavouritePageDto {
  @ApiProperty({ type: [FavouriteDto] }) items!: FavouriteDto[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0, description: 'Visible favourites only; concealed targets are not counted' }) total!: number;
}
