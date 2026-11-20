import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { CorrelatedRequest } from '../../platform/http';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ContentParamDto, ReasonActionDto, ReportIdParamDto, ReportQueryDto, ReportResolveDto } from './moderation.dto';
import { ModerationService, type ModerationEvidenceView, type ReportPageView } from './moderation.service';
import type { ReportView } from './reports.service';

/** GEN-09/10: administrator-only moderation; the guards establish the role and the service re-checks it for every caller. */
@ApiTags('moderation')
@ApiCookieAuth()
@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['Administrator'])
export class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Get('reports')
  @ApiOperation({ summary: 'GEN-09/10: report queue, Open by default, oldest first, ten per page' })
  @ApiOkResponse({ description: 'A page of reports' })
  listReports(@ActorParam() actor: Actor, @Query() query: ReportQueryDto): Promise<ReportPageView> {
    return this.moderation.listReports(actor, query);
  }

  @Patch('reports/:id')
  @ApiOperation({ summary: 'GEN-10: resolve a report as Dismissed, Hidden or Deleted, with an audit record' })
  @ApiOkResponse({ description: 'The resolved report. The same resolution again changes nothing; a different one is 409.' })
  resolve(@ActorParam() actor: Actor, @Param() params: ReportIdParamDto, @Body() input: ReportResolveDto, @Req() request: CorrelatedRequest): Promise<ReportView> {
    return this.moderation.resolveReport(actor, params.id, input, request.requestId);
  }

  @Get('content/:type/:id')
  @ApiOperation({ summary: 'GEN-10: moderation evidence for a post or comment, including hidden content' })
  @ApiOkResponse({ description: 'Author, plain text, accessible media, moderation state and report IDs. Reviews and itineraries are 409 until available.' })
  evidence(@ActorParam() actor: Actor, @Param() params: ContentParamDto): Promise<ModerationEvidenceView> {
    return this.moderation.evidence(actor, params.type, params.id);
  }

  @Patch('content/:type/:id/hide')
  @ApiOperation({ summary: 'GEN-10: hide a post or comment directly, with an audit record' })
  @ApiOkResponse({ description: 'The moderation evidence after hiding; open reports on it are resolved as Hidden.' })
  hide(@ActorParam() actor: Actor, @Param() params: ContentParamDto, @Body() input: ReasonActionDto, @Req() request: CorrelatedRequest): Promise<ModerationEvidenceView> {
    return this.moderation.hideContent(actor, params.type, params.id, input, request.requestId);
  }

  @Delete('content/:type/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'GEN-10: delete a post or comment directly, with an audit record' })
  @ApiNoContentResponse({ description: 'Deleted; reports are kept and resolved as Deleted.' })
  async remove(@ActorParam() actor: Actor, @Param() params: ContentParamDto, @Body() input: ReasonActionDto, @Req() request: CorrelatedRequest): Promise<void> {
    await this.moderation.deleteContent(actor, params.type, params.id, input, request.requestId);
  }
}
