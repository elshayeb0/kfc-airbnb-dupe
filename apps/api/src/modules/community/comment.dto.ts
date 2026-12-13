import { ApiProperty } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { Equals, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { MAX_COMMENT_LENGTH } from './post-rules';

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** BLG-05/07: body of POST /api/posts/:id/comments and PATCH /api/comments/:id; the owning operation repeats the checks. */
export class CommentInputDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_COMMENT_LENGTH }) @Transform(trimText) @IsString() @MinLength(1, { message: 'Write a comment' }) @MaxLength(MAX_COMMENT_LENGTH, { message: `Keep comments to ${MAX_COMMENT_LENGTH} characters` }) body!: string;
}

/** BLG-07: path parameter of the own-comment routes: an opaque 24-character identifier. */
export class CommentIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}

/** BLG-07: body of DELETE /api/comments/:id; the owning operation also requires the confirmation for every caller. */
export class ConfirmCommentDeletionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}
