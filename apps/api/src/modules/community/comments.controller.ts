import { Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam, OptionalActorParam } from '../accounts/actor';
import { AuthGuard, OptionalAuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { CommentInputDto } from './comment.dto';
import { CommentsService } from './comments.service';
import { PostIdParamDto, PostPageQueryDto } from './post.dto';
import type { CommentPageView, CommentView } from './post-view';

@ApiTags('community')
@Controller('posts')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  /** BLG-05: the guards establish identity and role only; the service enforces the public-parent and idempotency rules. */
  @Post(':id/comments')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters, kept for 30 days. A repeat with identical input returns the same comment; changed input returns 409; a deleted comment returns 410.' })
  @ApiOperation({ summary: 'BLG-05: comment on a public post exactly once per Idempotency-Key' })
  @ApiCreatedResponse({ description: 'The created comment, or the existing one for a repeated key with identical input. A post that is not public is 404.' })
  create(@ActorParam() actor: Actor, @Param() params: PostIdParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CommentInputDto): Promise<CommentView> {
    return this.comments.create(actor, params.id, idempotencyKey ?? '', input);
  }

  /** BLG-05, GEN-05: open to guests; the service applies the same reader rules as GET /api/posts/:id. */
  @Get(':id/comments')
  @UseGuards(OptionalAuthGuard)
  @ApiOperation({ summary: 'BLG-05: visible comments of a post, oldest first, ten per page' })
  @ApiOkResponse({ description: 'Hidden comments are excluded from items and total; deactivated commenters show as Deleted user. A post the reader may not open is 404.' })
  list(@OptionalActorParam() viewer: Actor | null, @Param() params: PostIdParamDto, @Query() query: PostPageQueryDto): Promise<CommentPageView> {
    return this.comments.listForPost(viewer, params.id, query);
  }
}
