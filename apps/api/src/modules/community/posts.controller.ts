import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { CreatePostDto } from './post.dto';
import { PostsService } from './posts.service';
import type { PostView } from './post-view';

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
}