import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNoContentResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { FavouriteDto, FavouriteIdParamDto, FavouriteInputDto, FavouritePageDto, FavouritePageQueryDto, FavouriteRemovalDto } from './favourites.dto';
import { FavouritesService } from './favourites.service';

/** BON-02: the guards establish identity and role only; FavouritesService enforces every business rule for all callers. */
@ApiTags('favourites')
@Controller('favourites')
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiCookieAuth()
@ApiUnauthorizedResponse({ description: 'UNAUTHENTICATED: no current active session' })
@ApiForbiddenResponse({ description: 'ROLE_FORBIDDEN for staff, ACCOUNT_SUSPENDED, PASSWORD_CHANGE_REQUIRED for a temporary-password session, ORIGIN_REJECTED for a browser mutation without the configured Origin' })
export class FavouritesController {
  constructor(private readonly favourites: FavouritesService) {}

  @Get()
  @ApiOperation({ summary: 'BON-02: list your favourite hotels and public itineraries, newest first, ten per page' })
  @ApiOkResponse({ type: FavouritePageDto, description: 'Only targets that are public now; hidden, private, deactivated or deleted targets are left out of items and total' })
  @ApiBadRequestResponse({ description: 'HTTP_400: invalid page or an unknown query field' })
  list(@ActorParam() actor: Actor, @Query() query: FavouritePageQueryDto): Promise<FavouritePageDto> {
    return this.favourites.list(actor, query.page ?? 1);
  }

  @Post()
  @ApiOperation({ summary: 'BON-02: save an active hotel or a public itinerary to your favourites' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters, scoped to you. The same key and input return the same favourite.' })
  @ApiCreatedResponse({ type: FavouriteDto })
  @ApiBadRequestResponse({ description: 'HTTP_400: missing or invalid Idempotency-Key, invalid kind or targetId, or an unknown field' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the target does not exist or is not public; the reason is never given' })
  @ApiConflictResponse({ description: 'STATE_CONFLICT: already saved, the key was used with other input, or the favourite saved with this key was removed' })
  add(@ActorParam() actor: Actor, @Body() input: FavouriteInputDto, @Headers('idempotency-key') idempotencyKey: string | undefined): Promise<FavouriteDto> {
    return this.favourites.add(actor, { kind: input.kind, targetId: input.targetId }, idempotencyKey ?? '');
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'BON-02: remove one of your favourites after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Removed' })
  @ApiBadRequestResponse({ description: 'HTTP_400: the body is not exactly { "confirmed": true } or the id is invalid' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such favourite of yours' })
  async remove(@ActorParam() actor: Actor, @Param() params: FavouriteIdParamDto, @Body() input: FavouriteRemovalDto): Promise<void> {
    await this.favourites.remove(actor, params.id, input);
  }
}
