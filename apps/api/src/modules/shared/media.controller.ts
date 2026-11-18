
import {
    Controller,
    Delete,
    Get,
    Param,
    Post,
    UploadedFile,
    UseGuards,
    UseInterceptors,
    Res,
    Req,
    Query,
    ParseEnumPipe,
    ParseFilePipe,
    MaxFileSizeValidator,
    FileTypeValidator,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response, Request } from 'express';

import { AuthGuard } from '../accounts/auth.guard';
import { ActorParam, type Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import { ACCESS_COOKIE, readCookie } from '../accounts/cookies';

import { MediaService } from './media.service';
import type { MediaTargetKind } from './shared.types';
import type { MediaAttachmentRead } from './shared.contracts';

const mediaTargetKinds: MediaTargetKind[] = [
    'Post',
    'Activity',
    'Hotel',
    'Airline',
];

@Controller()
export class MediaController {
    constructor(
        private readonly media: MediaService,
        private readonly accounts: AccountsService,
    ) {}

    @Post('media')
    @UseGuards(AuthGuard)
    @UseInterceptors(FileInterceptor('file'))
    async upload(
        @ActorParam() actor: Actor,
        @UploadedFile(
            new ParseFilePipe({
                validators: [
                    new MaxFileSizeValidator({ maxSize: 5_000_000 }),
                    new FileTypeValidator({ fileType: /^image\/(jpeg|png)$/ }),
                ],
            }),
        )
        file: {
            buffer: Buffer;
            mimetype: string;
        },
        @Query('targetKind', new ParseEnumPipe(mediaTargetKinds))
        targetKind: MediaTargetKind,
        @Query('targetId')
        targetId: string,
    ): Promise<MediaAttachmentRead> {
        return this.media.uploadAndAttach({
            actor,
            target: { kind: targetKind, id: targetId },
            bytes: file.buffer,
            declaredMimeType: file.mimetype as 'image/jpeg' | 'image/png',
        });
    }

    @Post('posts/:id/images')
    @UseGuards(AuthGuard)
    @UseInterceptors(FileInterceptor('file'))
    async uploadPostImage(
        @ActorParam() actor: Actor,
        @Param('id') postId: string,
        @UploadedFile(
            new ParseFilePipe({
                validators: [
                    new MaxFileSizeValidator({ maxSize: 5_000_000 }),
                    new FileTypeValidator({ fileType: /^image\/(jpeg|png)$/ }),
                ],
            }),
        )
        file: { buffer: Buffer; mimetype: string },
    ): Promise<MediaAttachmentRead> {
        return this.media.uploadAndAttach({
            actor,
            target: { kind: 'Post', id: postId },
            bytes: file.buffer,
            declaredMimeType: file.mimetype as 'image/jpeg' | 'image/png',
        });
    }

    @Post('activities/:id/images')
    @UseGuards(AuthGuard)
    @UseInterceptors(FileInterceptor('file'))
    async uploadActivityImage(
        @ActorParam() actor: Actor,
        @Param('id') activityId: string,
        @UploadedFile(
            new ParseFilePipe({
                validators: [
                    new MaxFileSizeValidator({ maxSize: 5_000_000 }),
                    new FileTypeValidator({ fileType: /^image\/(jpeg|png)$/ }),
                ],
            }),
        )
        file: { buffer: Buffer; mimetype: string },
    ): Promise<MediaAttachmentRead> {
        return this.media.uploadAndAttach({
            actor,
            target: { kind: 'Activity', id: activityId },
            bytes: file.buffer,
            declaredMimeType: file.mimetype as 'image/jpeg' | 'image/png',
        });
    }

    @Get('media/:assetId')
    async read(
        @Param('assetId') assetId: string,
        @Query('targetKind', new ParseEnumPipe(mediaTargetKinds))
        targetKind: MediaTargetKind,
        @Query('targetId') targetId: string,
        @Req() request: Request,
        @Res() response: Response,
    ): Promise<void> {
        const access = readCookie(request, ACCESS_COOKIE);

        const actor = access
            ? await this.accounts.authenticate(access)
            : null;

        const media = await this.media.readAuthorizedMedia({
            actor,
            target: { kind: targetKind, id: targetId },
            assetId,
        });

        response
            .type(media.mimeType)
            .send(media.bytes);
    }

    @Delete('posts/:id/images/:imageId')
    @UseGuards(AuthGuard)
    async removePostImage(
        @ActorParam() actor: Actor,
        @Param('id') postId: string,
        @Param('imageId') imageId: string,
    ): Promise<void> {
        await this.media.removeAttachment({
            actor,
            target: { kind: 'Post', id: postId },
            assetId: imageId,
        });
    }

    @Delete('activities/:id/images/:imageId')
    @UseGuards(AuthGuard)
    async removeActivityImage(
        @ActorParam() actor: Actor,
        @Param('id') activityId: string,
        @Param('imageId') imageId: string,
    ): Promise<void> {
        await this.media.removeAttachment({
            actor,
            target: { kind: 'Activity', id: activityId },
            assetId: imageId,
        });
    }

    @Delete('media/:assetId')
    @UseGuards(AuthGuard)
    async remove(
        @ActorParam() actor: Actor,
        @Param('assetId') assetId: string,
        @Query('targetKind', new ParseEnumPipe(mediaTargetKinds))
        targetKind: MediaTargetKind,
        @Query('targetId') targetId: string,
    ): Promise<void> {
        await this.media.removeAttachment({
            actor,
            target: { kind: targetKind, id: targetId },
            assetId,
        });
    }

    @Post('media/:assetId/clone')
    @UseGuards(AuthGuard)
    async clone(
        @ActorParam() actor: Actor,
        @Param('assetId') assetId: string,
        @Query('sourceKind', new ParseEnumPipe(mediaTargetKinds))
        sourceKind: MediaTargetKind,
        @Query('sourceId') sourceId: string,
        @Query('destinationKind', new ParseEnumPipe(mediaTargetKinds))
        destinationKind: MediaTargetKind,
        @Query('destinationId') destinationId: string,
    ): Promise<MediaAttachmentRead> {
        return this.media.cloneAndAttach({
            actor,
            source: {
                target: { kind: sourceKind, id: sourceId },
                assetId,
            },
            destination: {
                kind: destinationKind,
                id: destinationId,
            },
        });
    }
}
