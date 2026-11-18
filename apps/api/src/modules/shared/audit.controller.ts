
import {
    Controller,
    Get,
    Query,
    UseGuards,
    DefaultValuePipe,
    ParseIntPipe,
    ForbiddenException,
    BadRequestException,
} from '@nestjs/common';

import { AuthGuard } from '../accounts/auth.guard';
import { ActorParam, type Actor } from '../accounts/actor';
import { AuditService } from './audit.service';
import { auditActions, auditTargetKinds } from './shared.types';
import type { AuditRead } from './shared.contracts';

@Controller('admin/audit')
@UseGuards(AuthGuard)
export class AuditController {
    constructor(
        private readonly audit: AuditService,
    ) {}

    @Get()
    async list(
        @ActorParam() actor: Actor,
        @Query('beforeId') beforeId?: string,
        @Query('limit', new DefaultValuePipe(10), ParseIntPipe)
        limit?: number,
        @Query('action') action?: string,
        @Query('targetKind') targetKind?: string,
        @Query('actorId') actorId?: string,
        @Query('from') from?: string,
        @Query('to') to?: string,
        ): Promise<readonly AuditRead[]> {
        if (actor.role !== 'Administrator') {
            throw new ForbiddenException('Administrator access required');
        }

        if (action && !auditActions.includes(action as typeof auditActions[number])) {
            throw new BadRequestException('Invalid audit action');
        }

        if (targetKind && !auditTargetKinds.includes(targetKind as typeof auditTargetKinds[number])) {
            throw new BadRequestException('Invalid audit target kind');
        }

        const fromDate = from ? new Date(from) : undefined;
        const toDate = to ? new Date(to) : undefined;

        if (fromDate && Number.isNaN(fromDate.getTime())) {
            throw new BadRequestException('Invalid from date');
        }

        if (toDate && Number.isNaN(toDate.getTime())) {
            throw new BadRequestException('Invalid to date');
        }

        if (fromDate && toDate && fromDate > toDate) {
            throw new BadRequestException('From date must not be later than to date');
        }

        return this.audit.list({
            beforeId: beforeId ?? null,
            limit: limit ?? 10,
            ...(action ? { action: action as typeof auditActions[number] } : {}),
            ...(targetKind ? { targetKind: targetKind as typeof auditTargetKinds[number] } : {}),
            ...(actorId ? { actorId } : {}),
            ...(fromDate ? { from: fromDate } : {}),
            ...(toDate ? { to: toDate } : {}),
        });
    }
}
