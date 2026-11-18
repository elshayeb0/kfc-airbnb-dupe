import { ApiProperty } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { MAX_COMMENT_LENGTH } from './post-rules';

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** BLG-05/07: body of POST /api/posts/:id/comments and PATCH /api/comments/:id; the owning operation repeats the checks. */
export class CommentInputDto {
  @ApiProperty({ minLength: 1, maxLength: MAX_COMMENT_LENGTH }) @Transform(trimText) @IsString() @MinLength(1) @MaxLength(MAX_COMMENT_LENGTH) body!: string;
}
