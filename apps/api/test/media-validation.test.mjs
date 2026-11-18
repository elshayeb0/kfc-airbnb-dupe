
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

import {
  inspectMediaBytes,
  maximumMediaBytes,
  MediaValidationError,
} from '../dist/modules/shared/media.validation.js';

// Generate real, decodable images for testing.
const jpeg = await sharp({
  create: {
    width: 2,
    height: 2,
    channels: 3,
    background: { r: 255, g: 0, b: 0 },
  },
}).jpeg().toBuffer();

const png = await sharp({
  create: {
    width: 2,
    height: 2,
    channels: 3,
    background: { r: 0, g: 255, b: 0 },
  },
}).png().toBuffer();

test('accepts JPEG bytes and returns verified metadata', async () => {
  const result = await inspectMediaBytes(jpeg, 'image/jpeg');

  assert.equal(result.mimeType, 'image/jpeg');
  assert.equal(result.byteSize, jpeg.length);
  assert.equal(result.contentHash, createHash('sha256').update(jpeg).digest('hex'));
});

test('accepts PNG bytes and returns verified metadata', async () => {
  const result = await inspectMediaBytes(png, 'image/png');

  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.byteSize, png.length);
  assert.equal(result.contentHash, createHash('sha256').update(png).digest('hex'));
});

test('accepts a valid image exactly at the 5 MB limit', async () => {
  const bytes = Buffer.concat([
    jpeg,
    Buffer.alloc(maximumMediaBytes - jpeg.length),
  ]);

  const result = await inspectMediaBytes(bytes, 'image/jpeg');

  assert.equal(result.byteSize, maximumMediaBytes);
});

test('rejects empty files', async () => {
  await assert.rejects(
    inspectMediaBytes(Buffer.alloc(0), 'image/jpeg'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_EMPTY',
  );
});

test('rejects files larger than 5 MB', async () => {
  const bytes = Buffer.alloc(maximumMediaBytes + 1);
  jpeg.copy(bytes);

  await assert.rejects(
    inspectMediaBytes(bytes, 'image/jpeg'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_TOO_LARGE',
  );
});

test('rejects unsupported MIME types', async () => {
  await assert.rejects(
    inspectMediaBytes(jpeg, 'image/gif'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_UNSUPPORTED_TYPE',
  );
});

test('rejects a MIME type that does not match the actual bytes', async () => {
  await assert.rejects(
    inspectMediaBytes(jpeg, 'image/png'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_TYPE_MISMATCH',
  );
});

test('rejects bytes without a supported image signature', async () => {
  await assert.rejects(
    inspectMediaBytes(Buffer.from('not an image'), 'image/jpeg'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_INVALID_BYTES',
  );
});

test('rejects corrupted image data with a valid JPEG signature', async () => {
  const corrupted = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]);

  await assert.rejects(
    inspectMediaBytes(corrupted, 'image/jpeg'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_INVALID_BYTES',
  );
});

test('rejects non-Buffer input', async () => {
  await assert.rejects(
    inspectMediaBytes('not binary data', 'image/jpeg'),
    error => error instanceof MediaValidationError && error.code === 'MEDIA_INVALID_BYTES',
  );
});
