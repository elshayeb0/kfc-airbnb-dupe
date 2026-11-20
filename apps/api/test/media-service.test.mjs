import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaService } from '../dist/modules/shared/media.service.js';
import { CommunityMediaProvider } from '../dist/modules/community/community-media.provider.js';
import { ItineraryMediaProvider } from '../dist/modules/itineraries/itinerary-media.provider.js';

const authorId = '507f1f77bcf86cd799439012';
const anotherUserId = '507f1f77bcf86cd799439013';
const postId = '507f1f77bcf86cd799439011';

function createActor(id) {
  return {
    id,
    name: 'Test User',
    role: 'RegisteredUser',
    status: 'Active',
    preferredCurrency: 'EGP',
    moderatorAssignment: null,
    mustChangePassword: false,
  };
}

const author = createActor(authorId);
const anotherUser = createActor(anotherUserId);

function createProvider(post, authorStatus = 'Active') {
  const model = {
    findById() {
      return {
        select() {
          return this;
        },
        lean: async () => post,
      };
    },
  };

  const accounts = {
    readAccountStatus: async () => authorStatus,
  };

  return new CommunityMediaProvider({}, model, accounts);
}
const target = { kind: 'Post', id: postId };

test('post author can attach and remove images', async () => {
  const provider = createProvider({
    authorId: { toString: () => authorId },
  });

  await assert.doesNotReject(
    provider.assertCanAttach(author, target),
  );

  await assert.doesNotReject(
    provider.assertCanRemove(author, target),
  );
});
test('public post images remain readable when the author is Active or Suspended', async () => {
  for (const status of ['Active', 'Suspended']) {
    const provider = createProvider(
      {
        authorId: { toString: () => authorId },
        publicationStatus: 'Published',
        moderationState: 'Visible',
      },
      status,
    );

    await assert.doesNotReject(
      provider.assertCanRead(null, target),
    );

    await assert.doesNotReject(
      provider.assertCanRead(anotherUser, target),
    );
  }
});

test('deactivated authors public post images are hidden from guests and other users', async () => {
  const provider = createProvider(
    {
      authorId: { toString: () => authorId },
      publicationStatus: 'Published',
      moderationState: 'Visible',
    },
    'Deactivated',
  );

  await assert.rejects(
    provider.assertCanRead(null, target),
    error => error.getStatus() === 404,
  );

  await assert.rejects(
    provider.assertCanRead(anotherUser, target),
    error => error.getStatus() === 404,
  );
});

test('public post images are hidden when the author account no longer exists', async () => {
  const provider = createProvider(
    {
      authorId: { toString: () => authorId },
      publicationStatus: 'Published',
      moderationState: 'Visible',
    },
    null,
  );

  await assert.rejects(
    provider.assertCanRead(null, target),
    error => error.getStatus() === 404,
  );
});

test('another user cannot attach or remove post images', async () => {
  const provider = createProvider({
    authorId: { toString: () => authorId },
  });

  await assert.rejects(
    provider.assertCanAttach(anotherUser, target),
    error => error.getStatus() === 403,
  );

  await assert.rejects(
    provider.assertCanRemove(anotherUser, target),
    error => error.getStatus() === 403,
  );
});

test('any user can read images from published visible posts', async () => {
  const provider = createProvider({
    authorId: { toString: () => authorId },
    publicationStatus: 'Published',
    moderationState: 'Visible',
  });

  await assert.doesNotReject(
    provider.assertCanRead(null, target),
  );

  await assert.doesNotReject(
    provider.assertCanRead(anotherUser, target),
  );
});

test('a guest or another traveller cannot read images from drafts or hidden posts', async () => {
  const provider = createProvider({
    authorId: { toString: () => authorId },
    publicationStatus: 'Draft',
    moderationState: 'Visible',
  });

  await assert.doesNotReject(
    provider.assertCanRead(author, target),
  );

  await assert.rejects(
    provider.assertCanRead(anotherUser, target),
    error => error.getStatus() === 404,
  );

  await assert.rejects(
    provider.assertCanRead(null, target),
    error => error.getStatus() === 404,
  );
});

test('missing posts return 404', async () => {
  const provider = createProvider(null);

  await assert.rejects(
    provider.assertCanAttach(author, target),
    error => error.getStatus() === 404,
  );

  await assert.rejects(
    provider.assertCanRead(null, target),
    error => error.getStatus() === 404,
  );

  await assert.rejects(
    provider.assertCanRemove(author, target),
    error => error.getStatus() === 404,
  );
});

test('readAuthorizedMedia returns the exact stored image bytes', async () => {
    const originalBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47,
        0x0d, 0x0a, 0x1a, 0x0a,
        0x01, 0x02, 0x03, 0x04,
    ]);

    const assetId = '507f1f77bcf86cd799439015';
    const fileId = '507f1f77bcf86cd799439014';

    const mediaAssetModel = {
        findOne() {
            return {
                lean: async () => ({
                    _id: assetId,
                    fileId,
                }),
            };
        },
    };

    const mediaFileModel = {
        findById: async () => ({
            bytes: originalBytes,
            mimeType: 'image/png',
        }),
    };

    const authorization = {
        assertCanRead: async () => {},
    };

    const service = new MediaService(
        {},
        mediaAssetModel,
        mediaFileModel,
        authorization,
    );

    const result = await service.readAuthorizedMedia({
        actor: author,
        assetId,
        target,
    });

    assert.ok(Buffer.isBuffer(result.bytes));
    assert.ok(originalBytes.equals(result.bytes));
    assert.equal(result.mimeType, 'image/png');
});

test('public itinerary media remains readable for suspended owners but is hidden for deactivated owners', async () => {
  const itineraryId = '507f1f77bcf86cd799439016';
  const activityId = '507f1f77bcf86cd799439017';

  const activityModel = {
    findById: () => ({
      select: () => ({
        lean: async () => ({
          itineraryId: { toString: () => itineraryId },
        }),
      }),
    }),
  };

  const itineraryModel = {
    findById: () => ({
      select: () => ({
        lean: async () => ({
          ownerId: { toString: () => authorId },
          visibility: 'Public',
          moderationState: 'Visible',
        }),
      }),
    }),
  };

  let ownerStatus = 'Suspended';

  const accounts = {
    readAccountStatus: async () => ownerStatus,
  };

  const provider = new ItineraryMediaProvider(
    {},
    activityModel,
    itineraryModel,
    accounts,
  );

  const activityTarget = { kind: 'Activity', id: activityId };

  // Suspended owners' public, visible itinerary media remains readable.
  await provider.assertCanRead(anotherUser, activityTarget);
  await provider.assertCanRead(null, activityTarget);

  // Deactivated owners' media must be hidden from other users and anonymous readers.
  ownerStatus = 'Deactivated';

  await assert.rejects(
    provider.assertCanRead(anotherUser, activityTarget),
    error => error.getStatus() === 404,
  );

  await assert.rejects(
    provider.assertCanRead(null, activityTarget),
    error => error.getStatus() === 404,
  );
});
