import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import sharp from 'sharp';

import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database;
let app;
let base;
let connection;
let session;
let postId;

const headers = {
    'Content-Type': 'application/json',
    Origin: 'http://localhost:3000',
};

function cookies(response) {
    return response.headers
        .getSetCookie()
        .map(value => value.split(';')[0])
        .join('; ');
}

async function post(path, body, cookie) {
    return fetch(`${base}/api/auth/${path}`, {
        method: 'POST',
        headers: {
            ...headers,
            ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
    });
}

before(async () => {
    // Start a completely isolated, temporary MongoDB database.
    database = await startTestDatabase();

    app = await createApplication(readConfig(testEnvironment(database)));
    await app.listen(0, '127.0.0.1');

    base = await app.getUrl();
    connection = app.get(getConnectionToken());

    for (const model of Object.values(connection.models)) {
        await model.createIndexes();
    }

    // Create a test user.
    const user = {
        name: 'Media Test User',
        email: `media-${randomUUID()}@example.com`,
        password: 'travel12345',
        consent: true,
    };

    const registered = await post('register', user, '');
assert.ok(registered.ok, `Registration failed: ${registered.status}`);
const actor = await registered.json();

    const login = await post('login', {
        email: user.email,
        password: user.password,
    }, '');

assert.ok(login.ok, `Login failed: ${login.status}`);
    session = cookies(login);
    assert.ok(session, 'Login did not return an authentication cookie');

    // Create a Post owned by the logged-in user.
    postId = new Types.ObjectId();

    await connection.collection('posts').insertOne({
        _id: postId,
       authorId: new Types.ObjectId(actor.id),
        title: 'Media storage integration test',
        body: 'Testing image upload and retrieval',
        publicationStatus: 'Draft',
        moderationState: 'Hidden',
        publishedAt: null,
        tags: [],
        imageAssetIds: [],
        revision: 0,
    });
});

after(async () => {
    if (app) await app.close();
    if (database) await database.server.stop();
});

test('uploaded image bytes survive MongoDB storage and authorized HTTP retrieval', async () => {
    // Generate a real, valid 1x1 PNG image.
    const originalBytes = await sharp({
        create: {
            width: 1,
            height: 1,
            channels: 4,
            background: { r: 255, g: 0, b: 0, alpha: 1 },
        },
    }).png().toBuffer();

    // Upload the image through the actual HTTP endpoint.
    const form = new FormData();
    form.append(
        'file',
        new Blob([originalBytes], { type: 'image/png' }),
        'test.png',
    );

    const upload = await fetch(`${base}/api/posts/${postId}/images`, {
        method: 'POST',
        headers: {
            Cookie: session,
            Origin: 'http://localhost:3000',
        },
        body: form,
    });

assert.equal(upload.status, 201, `Upload failed: ${upload.status}`);
    const attachment = await upload.json();

    assert.ok(attachment.id, 'Upload response did not contain id');
    assert.equal(attachment.mimeType, 'image/png');
    assert.equal(attachment.byteSize, originalBytes.length);

    // Find the media asset and its associated file in MongoDB.
    const asset = await connection.collection('mediaAssets').findOne({
        _id: new Types.ObjectId(attachment.id),
    });

    assert.ok(asset, 'Media asset was not stored in MongoDB');
    assert.ok(asset.fileId, 'Media asset does not reference a file');

    const file = await connection.collection('mediaFiles').findOne({
        _id: asset.fileId,
    });

    assert.ok(file, 'Media file was not stored in MongoDB');

    // MongoDB may return BSON Binary instead of a Node.js Buffer.
    const storedBytes = Buffer.isBuffer(file.bytes)
        ? file.bytes
        : typeof file.bytes?.value === 'function'
            ? Buffer.from(file.bytes.value(true))
            : Buffer.from(file.bytes);

    assert.ok(
        originalBytes.equals(storedBytes),
        'Bytes stored in MongoDB differ from the original uploaded image',
    );

    // Download the same image through the actual authorized HTTP endpoint.
    const download = await fetch(
        `${base}/api/media/Post/${postId}/${attachment.id}`,
        {
            headers: {
                Cookie: session,
                Origin: 'http://localhost:3000',
            },
        },
    );

    assert.equal(download.status, 200, `Download failed: ${download.status}`);

    const downloadedBytes = Buffer.from(await download.arrayBuffer());

    assert.ok(
        originalBytes.equals(downloadedBytes),
        'Downloaded HTTP bytes differ from the original uploaded image',
    );

    assert.equal(download.headers.get('content-type')?.split(';')[0], 'image/png');

    const uploadAnother = () => {
        const next = new FormData();
        next.append('file', new Blob([originalBytes], { type: 'image/png' }), 'test.png');
        return fetch(`${base}/api/posts/${postId}/images`, {
            method: 'POST', headers: { Cookie: session, Origin: 'http://localhost:3000' }, body: next,
        });
    };
    for (let i = 0; i < 3; i += 1) assert.equal((await uploadAnother()).status, 201);
    const concurrent = await Promise.all([uploadAnother(), uploadAnother()]);
    assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 409]);
    assert.equal((await concurrent.find(response => response.status === 409).json()).code, 'IMAGE_LIMIT_REACHED');
    assert.equal(await connection.collection('mediaAssets').countDocuments({ uploadTargetKind: 'Post', uploadTargetId: postId }), 5);

});
