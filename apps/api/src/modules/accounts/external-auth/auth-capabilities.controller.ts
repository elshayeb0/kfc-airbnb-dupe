import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  GOOGLE_AUTH_PROVIDER,
} from './oauth-transaction.service';
import type { GoogleAuthProvider } from './google-auth.provider';

export interface AuthCapabilities {
  readonly google: boolean;
}

@ApiTags('accounts')
@Controller('auth')
export class AuthCapabilitiesController {
  constructor(
    @Inject(GOOGLE_AUTH_PROVIDER)
    private readonly googleProvider: GoogleAuthProvider | null,
  ) {}

  @Get('capabilities')
  @ApiOperation({
    summary: 'Read public authentication method availability',
  })
  getCapabilities(): AuthCapabilities {
    return {
      google: this.googleProvider !== null,
    };
  }
}
