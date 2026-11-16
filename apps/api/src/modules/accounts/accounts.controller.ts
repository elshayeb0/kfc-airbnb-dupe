import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AccountsService } from './accounts.service';
import { ActorDto, ChangePasswordDto, EmptyBodyDto, LoginDto, RegisterDto } from './accounts.dto';
import { Actor, ActorParam } from './actor';
import { AllowTemporaryPassword, AuthGuard } from './auth.guard';
import { RequireRoles, RolesGuard } from './roles.guard';
import { clearCredentials, readCookie, REFRESH_COOKIE, writeCredentials } from './cookies';
@ApiTags('accounts')
@Controller('auth')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}
  @Post('register') @ApiCreatedResponse({ type: ActorDto }) @ApiOperation({ summary: 'ACC-01: register a traveller with explicit consent' })
  register(@Body() input: RegisterDto): Promise<Actor> { return this.accounts.register(input); }
  @Post('login') @HttpCode(200) @ApiOkResponse({ type: ActorDto }) @ApiOperation({ summary: 'ACC-04/05: sign in using secure cookies' })
  async login(@Body() input: LoginDto, @Res({ passthrough: true }) response: Response): Promise<Actor> {
    const result = await this.accounts.login(input.email, input.password); writeCredentials(response, result.credentials); return result.actor;
  }
  @Get('me') @AllowTemporaryPassword() @ApiOkResponse({ type: ActorDto }) @UseGuards(AuthGuard) @ApiCookieAuth() @ApiOperation({ summary: 'ACC-19: current safe actor; no credential fields' })
  me(@ActorParam() actor: Actor): Actor { return actor; }
  @Patch('change-password') @HttpCode(204) @AllowTemporaryPassword() @UseGuards(AuthGuard) @ApiCookieAuth() @ApiOperation({ summary: 'ACC-08: change password and revoke all sessions' })
  async changePassword(@ActorParam() actor: Actor, @Body() input: ChangePasswordDto, @Res({ passthrough: true }) response: Response): Promise<void> {
    await this.accounts.changePassword(actor.id, input); clearCredentials(response);
  }
  @Post('refresh') @HttpCode(200) @ApiOkResponse({ type: ActorDto })
  async refresh(@Body() _input: EmptyBodyDto, @Req() req: Request, @Res({ passthrough: true }) response: Response): Promise<Actor> {
    const result = await this.accounts.refresh(readCookie(req, REFRESH_COOKIE)); writeCredentials(response, result.credentials); return result.actor;
  }
  @Post('logout') @HttpCode(204)
  async logout(@Body() _input: EmptyBodyDto, @Req() req: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    await this.accounts.logout(readCookie(req, REFRESH_COOKIE)); clearCredentials(response);
  }
}
@ApiTags('administration')
@Controller('admin')
export class FoundationAdminController {
  @Get('foundation') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth()
  foundation(): { status: string } { return { status: 'authorized' }; }
}
