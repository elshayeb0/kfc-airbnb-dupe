import { Body, Controller, Delete, Get, HttpCode, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { CommentIdParamDto, CommentInputDto, ConfirmCommentDeletionDto } from './comment.dto';
import { CommentsService } from './comments.service';
import type { CommentView } from './post-view';

@ApiTags('community')
@Controller('comments')
export class OwnCommentsController {
  constructor(private readonly comments: CommentsService) {}

  /** BLG-07: own comment only; the service never reads or returns the parent post. */
  @Get(':id/mine')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-07: read your own comment, even when its post can no longer be opened' })
  @ApiOkResponse({ description: 'The comment without any post content. A comment of another user is 404.' })
  readOwn(@ActorParam() actor: Actor, @Param() params: CommentIdParamDto): Promise<CommentView> {
    return this.comments.readOwn(actor, params.id);
  }

  /** BLG-07: own comment only; the service applies the creation text rules and never changes moderation state. */
  @Patch(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-07: edit your own comment, even when its post can no longer be opened' })
  @ApiOkResponse({ description: 'The edited comment. A comment of another user is 404; a concurrent edit is 409 STATE_CONFLICT.' })
  updateOwn(@ActorParam() actor: Actor, @Param() params: CommentIdParamDto, @Body() input: CommentInputDto): Promise<CommentView> {
    return this.comments.updateOwn(actor, params.id, input);
  }

  /** BLG-07: own comment only; the service requires confirmation for every caller. */
  @Delete(':id')
  @HttpCode(204)
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-07: delete your own comment after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Deleted; reports keep their target identity. A comment of another user is 404.' })
  async removeOwn(@ActorParam() actor: Actor, @Param() params: CommentIdParamDto, @Body() confirmation: ConfirmCommentDeletionDto): Promise<void> {
    await this.comments.removeOwn(actor, params.id, confirmation);
  }
}
