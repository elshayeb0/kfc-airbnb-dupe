import { Body, Controller, Delete, HttpCode, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ExpenseIdParamDto, UpdateBudgetDto, UpdateTransportDto } from './expenses.dto';
import { BudgetsService, TransportCostsService, type BudgetView, type TransportView } from './expenses.service';
import { ConfirmedActionDto } from './itineraries.dto';

/** ITN-14: routes addressed by budget entry ID; the guards establish identity and role, the service ownership and rules. */
@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('budgets')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-14: edit a budget entry of your own itinerary; an empty description clears it' })
  @ApiOkResponse({ description: 'The updated budget entry with its original amount and currency' })
  update(@ActorParam() actor: Actor, @Param() params: ExpenseIdParamDto, @Body() input: UpdateBudgetDto): Promise<BudgetView> {
    return this.budgets.update(actor, params.id, input);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'ITN-14: delete a budget entry of your own itinerary after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Deleted; totals no longer count it' })
  async remove(@ActorParam() actor: Actor, @Param() params: ExpenseIdParamDto, @Body() confirmation: ConfirmedActionDto): Promise<void> {
    await this.budgets.remove(actor, params.id, confirmation);
  }
}

/** ITN-16: routes addressed by transport cost ID. */
@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('transport-costs')
export class TransportCostsController {
  constructor(private readonly transports: TransportCostsService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-16: edit a transport cost of your own itinerary; a new day must belong to the same itinerary' })
  @ApiOkResponse({ description: 'The updated transport cost with its original amount and currency' })
  update(@ActorParam() actor: Actor, @Param() params: ExpenseIdParamDto, @Body() input: UpdateTransportDto): Promise<TransportView> {
    return this.transports.update(actor, params.id, input);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'ITN-16: delete a transport cost of your own itinerary after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Deleted; totals no longer count it' })
  async remove(@ActorParam() actor: Actor, @Param() params: ExpenseIdParamDto, @Body() confirmation: ConfirmedActionDto): Promise<void> {
    await this.transports.remove(actor, params.id, confirmation);
  }
}
