import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReferenceKindParams, ReferencePage, ReferencePageQuery } from './reference.dto';
import { ReferenceService } from './reference.service';

@ApiTags('Reference')
@Controller('reference')
export class ReferenceController {
  constructor(private readonly referenceService: ReferenceService) {}

  @Get(':kind')
  @ApiOperation({ summary: 'GEN-05/12: List public reference data, ten records per page.' })
  @ApiOkResponse({ type: ReferencePage })
  @ApiBadRequestResponse({ description: 'Invalid reference kind, page or unknown query field.' })
  list(@Param() params: ReferenceKindParams, @Query() query: ReferencePageQuery): Promise<ReferencePage> {
    return this.referenceService.list(params.kind, query.page ?? 1);
  }
}
