import { Controller, Get, Inject, Optional, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Connection } from 'mongoose';
import { APP_CONFIG, AppConfig } from '../platform/config';
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, @Optional() @InjectConnection() private readonly connection: Connection | undefined) {}
  @Get('live')
  @ApiOperation({ summary: 'Process liveness; database may be deliberately unconfigured in the standalone starter' })
  live(): { status: string; database: string } { return { status: 'alive', database: this.config.database ? 'configured' : 'disabled' }; }
  @Get('ready')
  @ApiOperation({ summary: 'Real readiness requires a connected database' })
  ready(): { status: string } {
    if (this.connection?.readyState !== 1) throw new ServiceUnavailableException('Database is not connected; configure Atlas before using domain features');
    return { status: 'ready' };
  }
}
