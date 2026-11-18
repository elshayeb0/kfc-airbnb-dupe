
import {
    Controller,
    Get,
    Patch,
    Param,
    Query,
    UseGuards,
    DefaultValuePipe,
    ParseIntPipe,
} from '@nestjs/common';

import { AuthGuard } from '../accounts/auth.guard';
import { ActorParam, type Actor } from '../accounts/actor';
import { NotificationService } from './notification.service';
import type { NotificationRead } from './shared.contracts';

@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationController {
    constructor(
        private readonly notifications: NotificationService,
    ) {}

    @Get()
    async list(
        @ActorParam() actor: Actor,
        @Query('beforeId') beforeId?: string,
        @Query('limit', new DefaultValuePipe(10), ParseIntPipe)
        limit?: number,
      ): Promise<readonly NotificationRead[]> {
        return this.notifications.list({
            recipientId: actor.id,
            beforeId: beforeId ?? null,
            limit: limit ?? 10,
        });
    }

    @Get('unread-count')
    async unreadCount(
        @ActorParam() actor: Actor,
        ): Promise<{ unreadCount: number }> {
        return {
            unreadCount: await this.notifications.unreadCount(actor.id),
        };
    }

    @Patch(':notificationId/read')
    async markRead(
        @ActorParam() actor: Actor,
        @Param('notificationId') notificationId: string,
    ): Promise<void> {
        await this.notifications.markRead(
            actor.id,
            notificationId,
            new Date(),
        );
    }
}
