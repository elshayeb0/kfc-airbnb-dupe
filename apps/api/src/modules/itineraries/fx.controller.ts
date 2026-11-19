import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { FxRatesService, type FxRatesView } from './fx-rates.service';

/** ITN-18: exchange-rate reads; the guards establish identity and role, the service the daily refresh and cache rules. */
@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('fx')
export class FxController {
  constructor(private readonly fx: FxRatesService) {}

  @Get('rates')
  @ApiOperation({ summary: 'ITN-18: current USD-based rates for every supported currency, with the rate date and whether they are cached' })
  @ApiOkResponse({ description: 'The newest complete snapshot; the first read of a UTC day may refresh it from the provider' })
  @ApiServiceUnavailableResponse({ description: 'FX_RATES_UNAVAILABLE: no complete snapshot has ever been stored' })
  rates(@ActorParam() actor: Actor): Promise<FxRatesView> {
    return this.fx.currentRates(actor);
  }
}
