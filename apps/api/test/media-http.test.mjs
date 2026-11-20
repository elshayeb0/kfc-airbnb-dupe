import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { getConnectionToken } from '@nestjs/mongoose';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

let database;
let app;
let base;
let connection;

function cookies(response) {
    return response.headers.getSetCookie()
        .map(value => value.split(';')[0])
        .join('; ');
}

before(async () => {
    database = await startTestDatabase();
    app = await createApplication(readConfig(testEnvironment(database)));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    connection = app.get(getConnectionToken());

    for (const model of Object.values(connection.models)) {
        await model.createIndexes();
    }
});

after(async () => {
    if (app) await app.close();
    if (database) await database.server.stop();
});

test('MEDIA: uploaded PNG is returned byte-for-byte through authorized HTTP GET', async () => {
    const user = {
        name: 'Media Test User',
        email: 'media-test@example.com',
        password: 'travel12345',
        consent: true,
    };

    const registered = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
        },
        body: JSON.stringify(user),
    });

    assert.equal(registered.status, 201, await registered.clone().text());

    const actor = await registered.json();

    const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
            email: user.email,
            password: user.password,
        }),
    });

    assert.equal(login.status, 200);
    const session = cookies(login);

    const { Types } = await import('mongoose');
    const postId = new Types.ObjectId();

    await connection.collection('posts').insertOne({
        _id: postId,
        authorId: new Types.ObjectId(actor.id),
        title: 'Media integration test',
        body: 'Testing image storage',
        publicationStatus: 'Draft',
        moderationState: 'Hidden',
        publishedAt: null,
        tags: ['travel'],
        createdAt: new Date(),
        updatedAt: new Date(),
        imageAssetIds: [],
        revision: 0,
    });

   const sharp = (await import('sharp')).default;

const originalBytes = await sharp({
    create: {
        width: 1,
        height: 1,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 },
    },
}).png().toBuffer();

    const form = new FormData();
    form.append(
        'file',
        new Blob([originalBytes], { type: 'image/png' }),
        'test.png',
    );

    const upload = await fetch(
        `${base}/api/posts/${postId}/images`,
        {
            method: 'POST',
            headers: {
                Cookie: session,
                Origin: 'http://localhost:3000',
            },
            body: form,
        },
    );

    const uploadText = await upload.text();
    assert.equal(upload.status, 201, uploadText);

    const attachment = JSON.parse(uploadText);
    assert.ok(attachment.id);
    assert.equal(attachment.url, `/api/media/Post/${postId}/${attachment.id}`);
    assert.equal(attachment.mimeType, 'image/png');
    assert.equal(attachment.byteSize, originalBytes.length);

    const post = await fetch(`${base}/api/posts/${postId}`, { headers: { Cookie: session } });
    assert.equal(post.status, 200, await post.clone().text());
    assert.deepEqual((await post.json()).images, [attachment]);

    const download = await fetch(
        `${base}${attachment.url}`,
        {
            headers: {
                Cookie: session,
                Origin: 'http://localhost:3000',
            },
        },
    );

    assert.equal(download.status, 200);

    const downloadedBytes = Buffer.from(await download.arrayBuffer());

    assert.equal(download.headers.get('content-type')?.split(';')[0], 'image/png');
    assert.deepEqual(downloadedBytes, originalBytes);

    const publicImageUrl =
        `${base}${attachment.url}`;

    // A published, visible post is readable by guests while its author is active.
    await connection.collection('posts').updateOne(
        { _id: postId },
        {
            $set: {
                publicationStatus: 'Published',
                moderationState: 'Visible',
            },
        },
    );

    let guestDownload = await fetch(publicImageUrl);
    assert.equal(guestDownload.status, 200);

    // Suspension alone must not hide otherwise-public content.
    await connection.collection('users').updateOne(
        { _id: new Types.ObjectId(actor.id) },
        { $set: { status: 'Suspended' } },
    );

    guestDownload = await fetch(publicImageUrl);
    assert.equal(guestDownload.status, 200);

    // Deactivation must hide the public image from guests.
    await connection.collection('users').updateOne(
        { _id: new Types.ObjectId(actor.id) },
        { $set: { status: 'Deactivated' } },
    );

    guestDownload = await fetch(publicImageUrl);
    assert.equal(guestDownload.status, 404);

    // Restore an active author, then verify draft/hidden content stays private.
    await connection.collection('users').updateOne(
        { _id: new Types.ObjectId(actor.id) },
        { $set: { status: 'Active' } },
    );

    await connection.collection('posts').updateOne(
        { _id: postId },
        {
            $set: {
                publicationStatus: 'Draft',
                moderationState: 'Hidden',
            },
        },
    );

    guestDownload = await fetch(publicImageUrl);
    assert.equal(guestDownload.status, 404);

    const ownerDownload = await fetch(publicImageUrl, {
        headers: { Cookie: session },
    });
    assert.equal(ownerDownload.status, 200);
});
