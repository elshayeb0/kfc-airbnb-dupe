import { ApiProperty } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { MAX_TAGS } from './post-rules';

/** Proposed limits; the contract has none yet, so they live here in one place until Ziad confirms them. */
export const maximumTitleLength: number = 150;
export const maximumBodyLength: number = 10000;

export const publicationStatuses = ['Draft', 'Published'] as const;
export type PublicationStatus = typeof publicationStatuses[number];

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** BLG-01/08: body of POST /api/posts. Tag normalization and duplicate checks belong to the owning operation. */
export class CreatePostDto {
  @ApiProperty({ minLength: 1, maxLength: maximumTitleLength }) @Transform(trimText) @IsString() @MinLength(1) @MaxLength(maximumTitleLength) title!: string;
  @ApiProperty({ minLength: 1, maxLength: maximumBodyLength }) @Transform(trimText) @IsString() @MinLength(1) @MaxLength(maximumBodyLength) body!: string;
  @ApiProperty({ type: [String], maxItems: MAX_TAGS, uniqueItems: true, example: ['rome'] }) @IsArray() @ArrayMaxSize(MAX_TAGS) @IsString({ each: true }) tags!: string[];
  @ApiProperty({ enum: publicationStatuses }) @IsIn(publicationStatuses) publicationStatus!: PublicationStatus;
}