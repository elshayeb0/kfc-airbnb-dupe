import { BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor, PayloadTooLargeException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import { ApiException } from '../../platform/http';
import { maximumMediaBytes } from './media.validation';

/** Multer stops reading at these limits, so an oversized or malformed upload is never fully buffered. */
// Reserve one byte for the parser limit so an image at the inclusive application limit can pass.
const MultipartImage = FileInterceptor('file', { limits: { fileSize: maximumMediaBytes + 1, files: 1, fields: 0 } });

/**
 * GEN-13: parses exactly one image file of at most 5,000,000 bytes and no other fields, before any handler or
 * owner check runs. Multer's limit errors become the catalog codes (413 IMAGE_TOO_LARGE, 400 IMAGE_UPLOAD_INVALID).
 */
@Injectable()
export class ImageUploadInterceptor implements NestInterceptor {
    private readonly multipart: NestInterceptor = new MultipartImage();

    async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
        try {
            return await this.multipart.intercept(context, {
                handle: (): Observable<unknown> => {
                    const { file } = context.switchToHttp().getRequest<{ file?: { size: number } }>();
                    if (file !== undefined && file.size > maximumMediaBytes) {
                        throw new ApiException(413, 'IMAGE_TOO_LARGE', 'Image must not exceed 5,000,000 bytes');
                    }
                    return next.handle();
                },
            });
        } catch (error: unknown) {
            if (error instanceof PayloadTooLargeException) {
                throw new ApiException(413, 'IMAGE_TOO_LARGE', 'Image must not exceed 5,000,000 bytes');
            }
            if (error instanceof BadRequestException) {
                throw new ApiException(400, 'IMAGE_UPLOAD_INVALID', 'Send exactly one image in the "file" field and no other fields');
            }
            throw error;
        }
    }
}
