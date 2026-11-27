import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam, OptionalActorParam } from '../accounts/actor';
import { AuthGuard, OptionalAuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ConfirmPostDeletionDto, CreatePostDto, PostFeedQueryDto, PostIdParamDto, PostItineraryDto, PostPageQueryDto, UpdatePostDto } from './post.dto';
import { PostsService } from './posts.service';
import type { PostPageView, PostView } from './post-view';

@ApiTags('community')
@Controller('posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  /** BLG-01: the guards establish identity and role only; the service enforces every business rule. */
  @Post()
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-01: create a draft or published post exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters, kept for 30 days. A repeat with identical input returns the same post; changed input returns 409; a deleted post returns 410.' })
  @ApiCreatedResponse({ description: 'The created post, or the existing one for a repeated key with identical input' })
  create(@ActorParam() actor: Actor, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreatePostDto): Promise<PostView> {
    return this.posts.create(actor, idempotencyKey ?? '', input);
  }

  /** BLG-02/09: public for guests and registered users; the service decides which posts are public. */
  @Get()
  @ApiOperation({ summary: 'BLG-02/09: public feed of published posts, filterable by keyword and tag, ten per page' })
  @ApiOkResponse({ description: 'Ranked by visible likes plus comments, then newest first publication. An empty result is an empty page.' })
  list(@Query() query: PostFeedQueryDto): Promise<PostPageView> {
    return this.posts.listPublished(query);
  }

  /** BLG-03: must stay declared before any ':id' route, or "mine" would be read as a post ID. */
  @Get('mine')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-03: own draft, published and hidden posts, newest update first, ten per page' })
  @ApiOkResponse({ description: 'Own post summaries with visible like and comment counts. An empty result is an empty page.' })
  listOwn(@ActorParam() actor: Actor, @Query() query: PostPageQueryDto): Promise<PostPageView> {
    return this.posts.listOwn(actor, query);
  }

  /** BLG-02: open to guests; must stay declared after 'mine'. The service decides who may read drafts and hidden posts. */
  @Get(':id')
  @UseGuards(OptionalAuthGuard)
  @ApiOperation({ summary: 'BLG-02: one post with body, tags, counts and the first page of visible comments' })
  @ApiOkResponse({ description: 'Public posts for everyone; own drafts and hidden posts for the author; published hidden posts for administrators. Otherwise 404.' })
  read(@OptionalActorParam() viewer: Actor | null, @Param() params: PostIdParamDto): Promise<PostView> {
    return this.posts.read(viewer, params.id);
  }

  /** BLG-04/08: author only; the service conceals other users' posts and enforces every edit rule. */
  @Patch(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-04/08: edit or unpublish an own post; moderation state and first publication time are never reset' })
  @ApiOkResponse({ description: 'The updated post. A post of another user is 404; a change committed while this edit is being written is 409 STATE_CONFLICT. Forms loaded earlier are not detected.' })
  update(@ActorParam() actor: Actor, @Param() params: PostIdParamDto, @Body() input: UpdatePostDto): Promise<PostView> {
    return this.posts.update(actor, params.id, input);
  }

  /** BLG-04: author only; the service conceals other users' posts and requires confirmation for every caller. */
  @Patch(':id/itinerary')
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-13 (bonus, proposed): attach one of your own public itineraries to your post, or detach it with null' })
  @ApiOkResponse({ description: 'The post; its itinerary shows only while the itinerary stays public' })
  @ApiBadRequestResponse({ description: 'Missing, unknown or invalid fields' })
  @ApiNotFoundResponse({ description: 'Post not found or not yours, or the itinerary is not one of your current public itineraries (private ones are not revealed)' })
  @ApiConflictResponse({ description: 'STATE_CONFLICT: the post changed concurrently; retry' })
  attachItinerary(@ActorParam() actor: Actor, @Param() params: PostIdParamDto, @Body() input: PostItineraryDto): Promise<PostView> {
    return this.posts.attachItinerary(actor, params.id, input.itineraryId);
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiOperation({ summary: 'BLG-04: delete an own post with its likes and comments after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Deleted; reports keep their target identities. A post of another user is 404.' })
  async remove(@ActorParam() actor: Actor, @Param() params: PostIdParamDto, @Body() confirmation: ConfirmPostDeletionDto): Promise<void> {
    await this.posts.remove(actor, params.id, confirmation);
  }
}