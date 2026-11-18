import { createHash } from 'node:crypto';
import sharp from 'sharp';

export const maximumMediaBytes = 5_000_000;

export type SupportedImageMimeType = 'image/jpeg' | 'image/png';

export interface VerifiedMediaFile {
  mimeType: SupportedImageMimeType;
  byteSize: number;
  contentHash: string;
}

export type MediaValidationErrorCode =
  | 'MEDIA_INVALID_BYTES'
  | 'MEDIA_EMPTY'
  | 'MEDIA_TOO_LARGE'
  | 'MEDIA_UNSUPPORTED_TYPE'
  | 'MEDIA_TYPE_MISMATCH';

export class MediaValidationError extends Error {
  constructor(public readonly code: MediaValidationErrorCode, message: string) {
    super(message);
    this.name = 'MediaValidationError';
  }
}

function detectImageMimeType(bytes: Buffer): SupportedImageMimeType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  return null;
}

export async function inspectMediaBytes(
  bytes: Buffer,
  declaredMimeType: string,
): Promise<VerifiedMediaFile> {


  if (!Buffer.isBuffer(bytes)) {
    throw new MediaValidationError('MEDIA_INVALID_BYTES', 'Uploaded file must contain binary data');
  }

  if (bytes.length === 0) {
    throw new MediaValidationError('MEDIA_EMPTY', 'Uploaded file is empty');
  }

  if (bytes.length > maximumMediaBytes) {
    throw new MediaValidationError('MEDIA_TOO_LARGE', 'Image must not exceed 5 MB');
  }

  if (declaredMimeType !== 'image/jpeg' && declaredMimeType !== 'image/png') {
    throw new MediaValidationError('MEDIA_UNSUPPORTED_TYPE', 'Only JPEG and PNG images are supported');
  }

  const detectedMimeType = detectImageMimeType(bytes);

  if (detectedMimeType === null) {
    throw new MediaValidationError('MEDIA_INVALID_BYTES', 'Uploaded bytes do not have a supported image signature');
  }

  if (detectedMimeType !== declaredMimeType) {
    throw new MediaValidationError('MEDIA_TYPE_MISMATCH', 'Declared image type does not match the uploaded bytes');
  }
    try {
    const metadata = await sharp(bytes, {
      failOn: 'error',
      limitInputPixels: 40_000_000,
    }).metadata();

    if (
      (detectedMimeType === 'image/jpeg' && metadata.format !== 'jpeg') ||
      (detectedMimeType === 'image/png' && metadata.format !== 'png')
    ) {
      throw new MediaValidationError(
        'MEDIA_INVALID_BYTES',
        'Image content could not be verified',
      );
    }

    await sharp(bytes, {
      failOn: 'error',
      limitInputPixels: 40_000_000,
    }).stats();
  } catch (error) {
    if (error instanceof MediaValidationError) throw error;

    throw new MediaValidationError(
      'MEDIA_INVALID_BYTES',
      'Uploaded file is not a valid JPEG or PNG image',
    );
  }

  return {
    mimeType: detectedMimeType,
    byteSize: bytes.length,
    contentHash: createHash('sha256').update(bytes).digest('hex'),
  };
}
