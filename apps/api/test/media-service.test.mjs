
import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaService } from '../dist/modules/shared/media.service.js';
import { CommunityMediaProvider } from '../dist/modules/community/community-media.provider.js';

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

function createProvider(post) {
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

  return new CommunityMediaProvider({}, model);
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

test('only the author can read images from drafts or hidden posts', async () => {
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


test('clones media with a unique storage key while reusing the original file', async () => {
    const originalFileId = '507f1f77bcf86cd799439014';
    const sourceAssetId = '507f1f77bcf86cd799439015';
    const clonedAssetId = '507f1f77bcf86cd799439016';

    const sourceAsset = {
        _id: sourceAssetId,
        fileId: originalFileId,
        mimeType: 'image/jpeg',
        byteSize: 1024,
        contentHash: 'test-hash',
    };

    let createdDocument;
    let attachedAsset;

    const session = { inTransaction: () => true };

    const connection = {
        id: 1,
        transaction: async (operation) => operation(session),
    };

    const mediaAssetModel = {
        findOne() {
            return {
                session() {
                    return this;
                },
                lean: async () => sourceAsset,
            };
        },

        create: async (documents, options) => {
            assert.equal(options.session, session);
            createdDocument = documents[0];

            return [{
                _id: { toString: () => clonedAssetId },
                ...documents[0],
            }];
        },
    };

    const authorization = {
        assertCanRead: async () => {},
        assertCanAttach: async () => {},
        attachAsset: async (target, assetId) => {
            attachedAsset = { target, assetId };
        },
    };

    // Use the same constructor dependencies as MediaService.
    const service = new MediaService(
        connection,
        mediaAssetModel,
        {},
        authorization,
    );

    const result = await service.cloneAndAttach({
        actor: {
            id: '507f1f77bcf86cd799439012',
        },
        source: {
            target: { kind: 'Post', id: '507f1f77bcf86cd799439017' },
            assetId: sourceAssetId,
        },
        destination: {
            kind: 'Post',
            id: '507f1f77bcf86cd799439018',
        },
    });

    assert.notEqual(createdDocument.storageKey, sourceAsset.storageKey);
    assert.equal(createdDocument.fileId.toString(), originalFileId);
    assert.equal(createdDocument.mimeType, 'image/jpeg');
    assert.equal(attachedAsset.assetId, clonedAssetId);
    assert.equal(result.assetId, clonedAssetId);
});
