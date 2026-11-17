import { Body, Controller, Delete, HttpCode, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ActivityIdParamDto, UpdateActivityDto } from './activities.dto';
import { ActivitiesService, type ActivityView } from './activities.service';
import { ConfirmedActionDto } from './itineraries.dto';

@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('activities')
export class ActivitiesController {
  constructor(private readonly activities: ActivitiesService) {}

  /** ITN-10: the guards establish identity and role only; the service enforces ownership and every business rule. */
  @Patch(':id')
  @ApiOperation({ summary: 'ITN-10: edit an activity of your own itinerary; explicit null clears time, cost or attraction' })
  @ApiOkResponse({ description: 'The updated activity' })
  update(@ActorParam() actor: Actor, @Param() params: ActivityIdParamDto, @Body() input: UpdateActivityDto): Promise<ActivityView> {
    return this.activities.update(actor, params.id, input);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'ITN-10: delete an activity of your own itinerary after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Deleted; budget totals no longer count its cost' })
  async remove(@ActorParam() actor: Actor, @Param() params: ActivityIdParamDto, @Body() confirmation: ConfirmedActionDto): Promise<void> {
    await this.activities.remove(actor, params.id, confirmation);
  }
}
