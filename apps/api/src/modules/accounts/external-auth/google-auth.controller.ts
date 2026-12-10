import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, Matches } from 'class-validator';
import { safeReturnDestination } from './return-destination';
import type { Request, Response } from 'express';
import { ApiException } from '../../../platform/http';
import { AccountsService } from '../accounts.service';
import { readCookie, writeCredentials } from '../cookies';
import {
  OAuthTransactionService,
  OAUTH_TRANSACTION_TTL_MS,
} from './oauth-transaction.service';
import { GoogleAuthRateLimiter } from './google-auth-rate-limiter';
import { OAuthCompletionService } from './oauth-completion.service';
import {
  GOOGLE_BINDING_COOKIE,
  GOOGLE_BINDING_COOKIE_OPTIONS,
} from './google-binding-cookie';

export { GOOGLE_BINDING_COOKIE } from './google-binding-cookie';

export const GOOGLE_AUTH_WEB_ORIGIN = Symbol('GOOGLE_AUTH_WEB_ORIGIN');



export class GoogleAuthStartDto {
  @IsIn(['sign-in', 'register'])
  intent!: 'sign-in' | 'register';

  @IsBoolean()
  consentAccepted!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  returnTo?: string | null;
}

export class GoogleAuthFinalizeDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  ticket!: string;
}

@ApiTags('accounts')
@Controller('auth/google')
export class GoogleAuthController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly transactions: OAuthTransactionService,
    private readonly completions: OAuthCompletionService,
    private readonly limiter: GoogleAuthRateLimiter,
    @Inject(GOOGLE_AUTH_WEB_ORIGIN)
    private readonly webOrigin: string,
  ) {}

  @Post('start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Initiate browser-bound Google authentication' })
  async start(
    @Body() input: GoogleAuthStartDto,
    @Res({ passthrough: true }) response: Response,
    @Req() request: Request,
  ): Promise<{ authorizationUrl: string }> {
    this.limiter.check('start');

    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');

    const previousBinding = readCookie(
      request,
      GOOGLE_BINDING_COOKIE,
    );

    if (previousBinding) {
      await this.accounts.invalidateGoogleAuthentication(
        previousBinding,
      );
    }

    const started = await this.transactions.start(
      input.intent,
      input.consentAccepted,
      input.returnTo,
    );

    response.cookie(
      GOOGLE_BINDING_COOKIE,
      started.browserBinding,
      {
        ...GOOGLE_BINDING_COOKIE_OPTIONS,
        maxAge: OAUTH_TRANSACTION_TTL_MS,
      },
    );

    return {
      authorizationUrl: started.authorizationUrl,
    };
  }

  @Get('callback')
  @ApiOperation({ summary: 'Verify Google and stage authentication' })
  async callback(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    if (request.method !== 'GET') {
      throw new ApiException(
        405,
        'METHOD_NOT_ALLOWED',
        'Unsupported authentication callback method',
      );
    }

    this.limiter.check('callback');

    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');

    const destination = new URL('/account', this.webOrigin);

    const browserBinding = readCookie(
      request,
      GOOGLE_BINDING_COOKIE,
    );

    const preserveDestination = (value: unknown): void => {
      const returnTo = safeReturnDestination(value);

      if (returnTo) {
        destination.searchParams.set('returnTo', returnTo);
      }
    };

    if (request.query.error !== undefined) {
      preserveDestination(
        await this.transactions.cancel(
          request.query.state,
          browserBinding,
        ),
      );
      destination.searchParams.set('google', 'failed');
      response.redirect(303, destination.toString());
      return;
    }

    try {
      const staged = await this.completions.stage({
        state: request.query.state,
        code: request.query.code,
        browserBinding,
      });

      preserveDestination(staged.returnTo);

      destination.searchParams.set('google', 'pending');
      destination.hash = new URLSearchParams({
        ticket: staged.ticket,
      }).toString();

      // No session credentials or cookie mutations here.
      response.redirect(303, destination.toString());
    } catch (error: unknown) {
      if (!(error instanceof ApiException)) throw error;

      preserveDestination(
        await this.transactions.retryDestination(
          request.query.state,
          browserBinding,
        ),
      );

      destination.searchParams.set('google', 'failed');
      response.redirect(303, destination.toString());
    }
  }

  @Post('finalize')
  @HttpCode(200)
  @ApiOperation({ summary: 'Finalize browser-bound Google authentication' })
  async finalize(
    @Body() input: GoogleAuthFinalizeDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ returnTo: string | null }> {
    this.limiter.check('finalize');

    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');

    const result = await this.accounts.finalizeGoogleSignIn({
      ticket: input.ticket,
      browserBinding: readCookie(
        request,
        GOOGLE_BINDING_COOKIE,
      ),
    });

    response.clearCookie(
      GOOGLE_BINDING_COOKIE,
      GOOGLE_BINDING_COOKIE_OPTIONS,
    );

    writeCredentials(response, result.credentials);

    return {
      returnTo: safeReturnDestination(result.returnTo),
    };
  }
}
