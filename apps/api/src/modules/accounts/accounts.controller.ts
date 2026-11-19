import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AccountsService } from './accounts.service';
import { AccountListQueryDto, AccountPageDto, AccountProfileDto, ActorDto, ChangePasswordDto, EmptyBodyDto, LoginDto, ModeratorCreateDto, ProfileUpdateDto, RegisterDto, TemporaryPasswordDto, UserProfileDto } from './accounts.dto';
import { CorrelatedRequest } from '../../platform/http';
import { AuditPageDto, AuditQueryDto } from '../shared/audit.dto';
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
@ApiTags('accounts')
@Controller('users')
@UseGuards(AuthGuard)
@ApiCookieAuth()
export class ProfileController {
  constructor(private readonly accounts: AccountsService) {}
  @Get('me') @ApiOkResponse({ type: UserProfileDto }) @ApiOperation({ summary: 'ACC-09: read own profile' })
  read(@ActorParam() actor: Actor): Promise<UserProfileDto> { return this.accounts.readProfile(actor.id); }
  @Patch('me') @ApiOkResponse({ type: UserProfileDto }) @ApiOperation({ summary: 'ACC-09: update own profile' })
  update(@ActorParam() actor: Actor, @Body() input: ProfileUpdateDto): Promise<UserProfileDto> { return this.accounts.updateProfile(actor.id, input); }
}
@ApiTags('administration')
@Controller('admin')
export class FoundationAdminController {
  constructor(private readonly accounts: AccountsService) {}
  @Get('audit-logs') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth() @ApiOkResponse({ type: AuditPageDto }) @ApiOperation({ summary: 'GEN-07: read administrative audit evidence' })
  auditLogs(@ActorParam() actor: Actor, @Query() query: AuditQueryDto): Promise<AuditPageDto> { return this.accounts.listAudit(actor.id, query); }
  @Post('moderators') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth() @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiCreatedResponse({ type: AccountProfileDto }) @ApiOperation({ summary: 'ACC-13: create an assigned moderator' })
  createModerator(@ActorParam() actor: Actor, @Body() input: ModeratorCreateDto, @Headers('idempotency-key') key: string | undefined, @Req() request: CorrelatedRequest): Promise<AccountProfileDto> {
    return this.accounts.createModerator(actor.id, input, key ?? '', request.requestId);
  }
  @Post('users/:id/reset-password') @HttpCode(200) @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth() @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiOkResponse({ type: AccountProfileDto }) @ApiOperation({ summary: 'ACC-07a: reset a user or moderator password' })
  reset(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: TemporaryPasswordDto, @Headers('idempotency-key') key: string | undefined, @Req() request: CorrelatedRequest): Promise<AccountProfileDto> {
    return this.accounts.resetPassword(actor.id, id, input, key ?? '', request.requestId);
  }
  @Get('accounts') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth() @ApiOkResponse({ type: AccountPageDto }) @ApiOperation({ summary: 'ACC-14: search accounts' })
  list(@ActorParam() actor: Actor, @Query() query: AccountListQueryDto): Promise<AccountPageDto> { return this.accounts.listAccounts(actor.id, query); }
  @Get('foundation') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth()
  foundation(): { status: string } { return { status: 'authorized' }; }
}
