import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ReportInputDto } from './report.dto';
import { ReportsService, type ReportView } from './reports.service';

@ApiTags('community')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** GEN-09: the guards establish identity and role only; the service enforces target access and once-per-item rules. */
  @Post()
  @UseGuards(AuthGuard, RolesGuard)
  @RequireRoles(['RegisteredUser'])
  @ApiCookieAuth()
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters, kept for 30 days. A repeat with identical input returns the same report; changed input returns 409.' })
  @ApiOperation({ summary: 'GEN-09: report a post or comment you can see, at most once per item' })
  @ApiCreatedResponse({ description: 'The Open report. An item you cannot see is 404; reporting it again is 409; Review and Itinerary reports are 409 until available.' })
  create(@ActorParam() actor: Actor, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: ReportInputDto): Promise<ReportView> {
    return this.reports.create(actor, idempotencyKey ?? '', input);
  }
}
