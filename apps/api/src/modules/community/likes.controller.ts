import { Controller, Delete, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { LikesService, type LikeResultView } from './likes.service';
import { PostIdParamDto } from './post.dto';

@ApiTags('community')
@Controller('posts')
export class LikesController {
  constructor(private readonly likes: LikesService) {}

  /** BLG-06: the guards establish identity and role only; the service enforces the public-parent and uniqueness rules. */
  @Post(':id/like')
  @HttpCode(200)
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeated like returns liked true without a second like.' })
  @ApiOperation({ summary: 'BLG-06: like a public post once' })
  @ApiOkResponse({ description: '{ liked: true, likeCount }. A draft, hidden, deactivated-author or missing post is 404.' })
  like(@ActorParam() actor: Actor, @Param() params: PostIdParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined): Promise<LikeResultView> {
    return this.likes.like(actor, params.id, idempotencyKey ?? '');
  }

  /** BLG-06: removing a like that does not exist is not an error; it answers liked false. */
  @Delete(':id/like')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-06: remove the own like from a public post' })
  @ApiOkResponse({ description: '{ liked: false, likeCount }. A draft, hidden, deactivated-author or missing post is 404.' })
  unlike(@ActorParam() actor: Actor, @Param() params: PostIdParamDto): Promise<LikeResultView> {
    return this.likes.unlike(actor, params.id);
  }
}
