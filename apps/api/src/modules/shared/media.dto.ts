import { ApiProperty } from '@nestjs/swagger';
import { Equals } from 'class-validator';
import type { MediaTargetKind } from './shared.types';

export const mediaTargetKinds: readonly MediaTargetKind[] = ['Post', 'Activity', 'Hotel', 'Airline'];

/** Catalog `ConfirmedAction` for image removal. */
export class ConfirmMediaRemovalDto {
    @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** Swagger documentation of catalog `ImageUpload` (multipart field `file`). */
export class ImageUploadDto {
    @ApiProperty({ type: 'string', format: 'binary', description: 'JPEG or PNG, at most 5,000,000 bytes' }) file!: string;
}

/** Swagger documentation of catalog `Media`. */
export class MediaDto {
    @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) id!: string;
    @ApiProperty({ format: 'uri-reference', description: 'Authorized read path /api/media/:targetKind/:targetId/:imageId' }) url!: string;
    @ApiProperty({ enum: ['image/jpeg', 'image/png'] }) mimeType!: 'image/jpeg' | 'image/png';
    @ApiProperty({ minimum: 1, maximum: 5000000 }) byteSize!: number;
}
