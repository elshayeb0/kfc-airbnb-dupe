import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { ArrayMaxSize, Equals, IsArray, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { MAX_KEYWORD_LENGTH, MAX_TAG_LENGTH, MAX_TAGS } from './post-rules';

/** Proposed limits; the contract has none yet, so they live here in one place until Ziad confirms them. */
export const maximumTitleLength: number = 150;
export const maximumBodyLength: number = 10000;
/** Keeps (page - 1) * 10 far below the largest safe skip, like the itinerary list. */
export const maximumFeedPage: number = 214748364;

export const publicationStatuses = ['Draft', 'Published'] as const;
export type PublicationStatus = typeof publicationStatuses[number];

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

/** BLG-01/08: body of POST /api/posts. Tag normalization and duplicate checks belong to the owning operation. */
export class CreatePostDto {
  @ApiProperty({ minLength: 1, maxLength: maximumTitleLength }) @Transform(trimText) @IsString() @MinLength(1, { message: 'Enter a title' }) @MaxLength(maximumTitleLength, { message: `Keep the title to ${maximumTitleLength} characters` }) title!: string;
  @ApiProperty({ minLength: 1, maxLength: maximumBodyLength }) @Transform(trimText) @IsString() @MinLength(1, { message: 'Write your story' }) @MaxLength(maximumBodyLength, { message: `Keep the story to ${maximumBodyLength} characters` }) body!: string;
  @ApiProperty({ type: [String], maxItems: MAX_TAGS, uniqueItems: true, example: ['rome'] }) @IsArray() @ArrayMaxSize(MAX_TAGS) @IsString({ each: true }) tags!: string[];
  @ApiProperty({ enum: publicationStatuses }) @IsIn(publicationStatuses) publicationStatus!: PublicationStatus;
}

/**
 * BLG-04/08: body of PATCH /api/posts/:id. Each field follows the CreatePostDto rules when supplied.
 * The owning operation rejects an empty body, normalizes tags and decides publication timestamps.
 */
export class UpdatePostDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: maximumTitleLength }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1, { message: 'Enter a title' }) @MaxLength(maximumTitleLength, { message: `Keep the title to ${maximumTitleLength} characters` }) title?: string;
  @ApiPropertyOptional({ minLength: 1, maxLength: maximumBodyLength }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1, { message: 'Write your story' }) @MaxLength(maximumBodyLength, { message: `Keep the story to ${maximumBodyLength} characters` }) body?: string;
  @ApiPropertyOptional({ type: [String], maxItems: MAX_TAGS, uniqueItems: true, example: ['rome'] }) @ValidateIf(isSupplied) @IsArray() @ArrayMaxSize(MAX_TAGS) @IsString({ each: true }) tags?: string[];
  @ApiPropertyOptional({ enum: publicationStatuses }) @ValidateIf(isSupplied) @IsIn(publicationStatuses) publicationStatus?: PublicationStatus;
}

/** BLG-13: body of PATCH /api/posts/:id/itinerary (the reserved PostItinerary shape); null detaches. */
export class PostItineraryDto {
  @ApiProperty({ type: String, nullable: true, pattern: '^[a-fA-F0-9]{24}$', description: 'One of your own Public itineraries, or null to detach' })
  @ValidateIf((_object: PostItineraryDto, value: unknown): boolean => value !== null) @IsString() @Matches(/^[a-fA-F0-9]{24}$/) itineraryId!: string | null;
}

/** Path parameter of the single-post routes: an opaque 24-character identifier. */
export class PostIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}

/** BLG-04: body of DELETE /api/posts/:id; the owning operation also requires the confirmation for every caller. */
export class ConfirmPostDeletionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** BLG-02/09: query of GET /api/posts. Trimming, lowercasing and length checks belong to the owning operation. */
export class PostFeedQueryDto {
  @ApiPropertyOptional({ maxLength: MAX_KEYWORD_LENGTH, description: 'Literal case-insensitive substring of title, tags or author name' }) @ValidateIf(isSupplied) @IsString() keyword?: string;
  @ApiPropertyOptional({ maxLength: MAX_TAG_LENGTH, description: 'Exact tag after trimming and lowercasing' }) @ValidateIf(isSupplied) @IsString() tag?: string;
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumFeedPage }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumFeedPage) page?: number;
}

/** BLG-08: path parameter of GET /api/tags/:tag/posts. Trimming, lowercasing and length checks belong to the owning operation. */
export class TagParamDto {
  @ApiProperty({ maxLength: MAX_TAG_LENGTH, description: 'Exact tag after trimming and lowercasing' }) @IsString() tag!: string;
}

/** BLG-03/08: query of GET /api/posts/mine and GET /api/tags/:tag/posts; only the page can be chosen. */
export class PostPageQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumFeedPage }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumFeedPage) page?: number;
}