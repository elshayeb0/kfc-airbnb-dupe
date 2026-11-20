import { Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../accounts/auth.guard';
import { ActorParam, type Actor } from '../accounts/actor';
import { NotificationService } from './notification.service';
import { NotificationDto, NotificationPageDto, NotificationPageQueryDto, UnreadDto } from './notification.dto';
import type { NotificationPage, NotificationView } from './shared.contracts';

/** GEN-01: the signed-in recipient's notifications only; the recipient always comes from the session. */
@ApiTags('notifications')
@ApiCookieAuth()
@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationController {
    constructor(private readonly notifications: NotificationService) {}

    @Get()
    @ApiOkResponse({ type: NotificationPageDto })
    list(@ActorParam() actor: Actor, @Query() query: NotificationPageQueryDto): Promise<NotificationPage> {
        return this.notifications.list({ recipientId: actor.id, page: query.page ?? 1 });
    }

    @Get('unread-count')
    @ApiOkResponse({ type: UnreadDto })
    async unreadCount(@ActorParam() actor: Actor): Promise<{ unreadCount: number }> {
        return { unreadCount: await this.notifications.unreadCount(actor.id) };
    }

    @Patch(':id/read')
    @ApiOkResponse({ type: NotificationDto })
    markRead(@ActorParam() actor: Actor, @Param('id') id: string): Promise<NotificationView> {
        return this.notifications.markRead(actor.id, id, new Date());
    }
}
