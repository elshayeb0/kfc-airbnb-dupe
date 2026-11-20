import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, Post, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { ImageUploadInterceptor } from './image-upload.interceptor';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthGuard, OptionalAuthGuard } from '../accounts/auth.guard';
import { ActorParam, OptionalActorParam, type Actor } from '../accounts/actor';
import { ApiException } from '../../platform/http';
import { MediaService } from './media.service';
import { ConfirmMediaRemovalDto, ImageUploadDto, MediaDto, mediaTargetKinds } from './media.dto';
import type { MediaAttachmentRead } from './shared.contracts';
import type { MediaTargetKind } from './shared.types';

interface UploadedImage {
    buffer: Buffer;
    mimetype: string;
}

/** GEN-13: catalog image routes; each owning domain authorizes its own target through the media router. */
@ApiTags('media')
@Controller()
export class MediaController {
    constructor(private readonly media: MediaService) {}

    @Post('posts/:id/images')
    @ApiCookieAuth() @ApiConsumes('multipart/form-data') @ApiBody({ type: ImageUploadDto }) @ApiCreatedResponse({ type: MediaDto })
    @UseGuards(AuthGuard)
    @UseInterceptors(ImageUploadInterceptor)
    uploadPostImage(@ActorParam() actor: Actor, @Param('id') id: string, @UploadedFile() file: UploadedImage | undefined): Promise<MediaAttachmentRead> {
        return this.upload(actor, 'Post', id, file);
    }

    @Post('activities/:id/images')
    @ApiCookieAuth() @ApiConsumes('multipart/form-data') @ApiBody({ type: ImageUploadDto }) @ApiCreatedResponse({ type: MediaDto })
    @UseGuards(AuthGuard)
    @UseInterceptors(ImageUploadInterceptor)
    uploadActivityImage(@ActorParam() actor: Actor, @Param('id') id: string, @UploadedFile() file: UploadedImage | undefined): Promise<MediaAttachmentRead> {
        return this.upload(actor, 'Activity', id, file);
    }

    @Post('hotels/:id/images')
    @ApiCookieAuth() @ApiConsumes('multipart/form-data') @ApiBody({ type: ImageUploadDto }) @ApiCreatedResponse({ type: MediaDto })
    @UseGuards(AuthGuard)
    @UseInterceptors(ImageUploadInterceptor)
    uploadHotelImage(@ActorParam() actor: Actor, @Param('id') id: string, @UploadedFile() file: UploadedImage | undefined): Promise<MediaAttachmentRead> {
        return this.upload(actor, 'Hotel', id, file);
    }

    @Post('airlines/:id/images')
    @ApiCookieAuth() @ApiConsumes('multipart/form-data') @ApiBody({ type: ImageUploadDto }) @ApiCreatedResponse({ type: MediaDto })
    @UseGuards(AuthGuard)
    @UseInterceptors(ImageUploadInterceptor)
    uploadAirlineImage(@ActorParam() actor: Actor, @Param('id') id: string, @UploadedFile() file: UploadedImage | undefined): Promise<MediaAttachmentRead> {
        return this.upload(actor, 'Airline', id, file);
    }

    /**
     * GEN-13: streams the bytes only after the owning target authorizes the current association. Guests have no
     * access cookie; a present cookie is authenticated like every other public read (OptionalAuthGuard).
     */
    @Get('media/:targetKind/:targetId/:imageId')
    @ApiOkResponse({ description: 'The image bytes (image/jpeg or image/png)' })
    @UseGuards(OptionalAuthGuard)
    async read(
        @OptionalActorParam() actor: Actor | null,
        @Param('targetKind', new ParseEnumPipe(mediaTargetKinds)) targetKind: MediaTargetKind,
        @Param('targetId') targetId: string,
        @Param('imageId') imageId: string,
        @Res() response: Response,
    ): Promise<void> {
        const media = await this.media.readAuthorizedMedia({ actor, target: { kind: targetKind, id: targetId }, assetId: imageId });
        response.type(media.mimeType).send(media.bytes);
    }

    @Delete('posts/:id/images/:imageId')
    @ApiCookieAuth() @ApiNoContentResponse()
    @HttpCode(204)
    @UseGuards(AuthGuard)
    async removePostImage(@ActorParam() actor: Actor, @Param('id') id: string, @Param('imageId') imageId: string, @Body() _confirmation: ConfirmMediaRemovalDto): Promise<void> {
        await this.media.removeAttachment({ actor, target: { kind: 'Post', id }, assetId: imageId });
    }

    @Delete('activities/:id/images/:imageId')
    @ApiCookieAuth() @ApiNoContentResponse()
    @HttpCode(204)
    @UseGuards(AuthGuard)
    async removeActivityImage(@ActorParam() actor: Actor, @Param('id') id: string, @Param('imageId') imageId: string, @Body() _confirmation: ConfirmMediaRemovalDto): Promise<void> {
        await this.media.removeAttachment({ actor, target: { kind: 'Activity', id }, assetId: imageId });
    }

    @Delete('hotels/:id/images/:imageId')
    @ApiCookieAuth() @ApiNoContentResponse()
    @HttpCode(204)
    @UseGuards(AuthGuard)
    async removeHotelImage(@ActorParam() actor: Actor, @Param('id') id: string, @Param('imageId') imageId: string, @Body() _confirmation: ConfirmMediaRemovalDto): Promise<void> {
        await this.media.removeAttachment({ actor, target: { kind: 'Hotel', id }, assetId: imageId });
    }

    @Delete('airlines/:id/images/:imageId')
    @ApiCookieAuth() @ApiNoContentResponse()
    @HttpCode(204)
    @UseGuards(AuthGuard)
    async removeAirlineImage(@ActorParam() actor: Actor, @Param('id') id: string, @Param('imageId') imageId: string, @Body() _confirmation: ConfirmMediaRemovalDto): Promise<void> {
        await this.media.removeAttachment({ actor, target: { kind: 'Airline', id }, assetId: imageId });
    }

    private upload(actor: Actor, kind: MediaTargetKind, id: string, file: UploadedImage | undefined): Promise<MediaAttachmentRead> {
        if (file === undefined) {
            throw new ApiException(400, 'IMAGE_REQUIRED', 'Attach one JPEG or PNG image in the "file" field');
        }
        return this.media.uploadAndAttach({ actor, target: { kind, id }, bytes: file.buffer, declaredMimeType: file.mimetype });
    }
}
