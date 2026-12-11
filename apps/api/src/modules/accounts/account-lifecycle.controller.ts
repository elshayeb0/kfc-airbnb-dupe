import {
  invalidatePendingGoogleAuthentication,
} from './external-auth/google-binding-cookie';
import { AccountsService } from './accounts.service';
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsMongoId } from 'class-validator';
import type { Response } from 'express';
import type { CorrelatedRequest } from '../../platform/http';
import { BookingRefundSummaryDto, RefundDto } from '../payments/payments.dto';
import { AccountLifecycleWorkflow } from './account-lifecycle.workflow';
import { AccountStatusActionDto, ConfirmedActionDto, UserProfileDto } from './accounts.dto';
import { Actor, ActorParam } from './actor';
import { AdminBookingQueryDto } from './admin-booking-query';
import { AuthGuard } from './auth.guard';
import type { AdminBookingStatus, AdminBookingSummary, LifecycleProviderKind } from './booking-lifecycle.contracts';
import { clearCredentials } from './cookies';
import { RequireRoles, RolesGuard } from './roles.guard';

class LifecycleTargetDto {
  @ApiProperty() @IsMongoId() id!: string;
}

class LifecycleProviderTargetDto extends LifecycleTargetDto {
  @ApiProperty({ enum: ['Airline', 'Hotel'] }) @IsIn(['Airline', 'Hotel']) type!: LifecycleProviderKind;
}

class LifecycleAcceptedDto {
  @ApiProperty({ enum: [true] }) accepted!: true;
}

class AdminBookingAuthorDto {
  @ApiProperty({ type: String, nullable: true }) id!: string | null;
  @ApiProperty() name!: string;
}

class AdminBookingSummaryDto implements AdminBookingSummary {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['Flight', 'Hotel'] }) kind!: 'Flight' | 'Hotel';
  @ApiProperty({ type: String, nullable: true }) reference!: string | null;
  @ApiProperty({ type: AdminBookingAuthorDto }) owner!: AdminBookingAuthorDto;
  @ApiProperty() providerName!: string;
  @ApiProperty({ format: 'date' }) travelStartDate!: string;
  @ApiProperty({ format: 'date' }) travelEndDate!: string;
  @ApiProperty() totalUsdMinor!: number;
  @ApiProperty({ enum: ['USD'] }) currency!: 'USD';
  @ApiProperty({ enum: ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'] }) status!: AdminBookingStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) invalidationReason!: string | null;
  @ApiProperty({ type: RefundDto, nullable: true }) refund!: AdminBookingSummary['refund'];
  @ApiPropertyOptional({ type: BookingRefundSummaryDto }) refundSummary?: AdminBookingSummary['refundSummary'];
}

class AdminBookingPageDto {
  @ApiProperty({ type: [AdminBookingSummaryDto] }) items!: readonly AdminBookingSummary[];
  @ApiProperty() page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty() total!: number;
}

@ApiTags('administration')
@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['Administrator'])
@ApiCookieAuth()
export class AdminAccountLifecycleController {
  constructor(private readonly workflow: AccountLifecycleWorkflow) {}

  @Patch('accounts/:id/suspend')
  @ApiOkResponse({ type: UserProfileDto })
  @ApiOperation({ summary: 'ACC-15/16: suspend an account' })
  suspend(@ActorParam() actor: Actor, @Param() target: LifecycleTargetDto, @Body() input: AccountStatusActionDto, @Req() request: CorrelatedRequest): Promise<UserProfileDto> {
    return this.workflow.suspend({ actorId: actor.id, targetId: target.id, confirmed: input.confirmed, reason: input.reason, correlationId: request.requestId });
  }

  @Patch('accounts/:id/reactivate')
  @ApiOkResponse({ type: UserProfileDto })
  @ApiOperation({ summary: 'ACC-15/16: reactivate an account' })
  reactivate(@ActorParam() actor: Actor, @Param() target: LifecycleTargetDto, @Body() input: AccountStatusActionDto, @Req() request: CorrelatedRequest): Promise<UserProfileDto> {
    return this.workflow.reactivate({ actorId: actor.id, targetId: target.id, confirmed: input.confirmed, reason: input.reason, correlationId: request.requestId });
  }

  @Patch('providers/:type/:id/deactivate')
  @ApiOkResponse({ type: LifecycleAcceptedDto })
  @ApiOperation({ summary: 'ACC-15: deactivate a hotel or airline' })
  async deactivateProvider(@ActorParam() actor: Actor, @Param() target: LifecycleProviderTargetDto, @Body() input: AccountStatusActionDto, @Req() request: CorrelatedRequest): Promise<LifecycleAcceptedDto> {
    await this.workflow.changeProvider({ actorId: actor.id, targetId: target.id, confirmed: input.confirmed, reason: input.reason, correlationId: request.requestId }, target.type, 'Deactivated');
    return { accepted: true };
  }

  @Patch('providers/:type/:id/reactivate')
  @ApiOkResponse({ type: LifecycleAcceptedDto })
  @ApiOperation({ summary: 'ACC-15: reactivate a hotel or airline' })
  async reactivateProvider(@ActorParam() actor: Actor, @Param() target: LifecycleProviderTargetDto, @Body() input: AccountStatusActionDto, @Req() request: CorrelatedRequest): Promise<LifecycleAcceptedDto> {
    await this.workflow.changeProvider({ actorId: actor.id, targetId: target.id, confirmed: input.confirmed, reason: input.reason, correlationId: request.requestId }, target.type, 'Active');
    return { accepted: true };
  }

  @Get('bookings')
  @ApiOkResponse({ type: AdminBookingPageDto })
  @ApiOperation({ summary: 'ACC-17: list flight and hotel bookings' })
  listBookings(@ActorParam() actor: Actor, @Query() input: AdminBookingQueryDto): Promise<AdminBookingPageDto> {
    return this.workflow.listBookings(actor.id, input);
  }
}

@ApiTags('accounts')
@Controller('users')
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiCookieAuth()
export class AccountDeactivationController {
  constructor(
    private readonly workflow: AccountLifecycleWorkflow,
    private readonly accounts: AccountsService,
  ) {}

  @Delete('me')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: 'ACC-12: deactivate your account after confirmed travel finishes' })
  async deactivate(@ActorParam() actor: Actor, @Body() input: ConfirmedActionDto, @Req() request: CorrelatedRequest, @Res({ passthrough: true }) response: Response): Promise<void> {
    await invalidatePendingGoogleAuthentication(
      request,
      response,
      binding => this.accounts.invalidateGoogleAuthentication(binding),
    );

    await this.workflow.deactivateSelf(
      actor.id,
      input.confirmed,
      request.requestId,
    );
    clearCredentials(response);
  }
}
