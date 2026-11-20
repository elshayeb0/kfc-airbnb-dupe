import { Controller, Get, Query } from '@nestjs/common';
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReferencePage, ReferencePageQuery } from '../reference/reference.dto';
import { ReferenceService } from '../reference/reference.service';

/** FLT-02: the PDF's airport route over the same read-only reference data that flight creation and search accept. */
@ApiTags('airports')
@Controller('airports')
export class AirportsController {
  constructor(private readonly reference: ReferenceService) {}

  @Get()
  @ApiOperation({ summary: 'FLT-02/GEN-05: predefined read-only airports (IATA code, name, city, country, time zone), ten per page' })
  @ApiOkResponse({ type: ReferencePage }) @ApiBadRequestResponse({ description: 'Invalid page or unknown query field' })
  list(@Query() query: ReferencePageQuery): Promise<ReferencePage> { return this.reference.list('airports', query.page ?? 1); }
}
