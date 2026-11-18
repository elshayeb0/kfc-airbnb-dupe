
import {
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import {
  Connection,
  Model,
  Types,
} from 'mongoose';

import {
  runDatabaseTransaction,
  transactionSession,
} from '../../database/transaction';
import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';

import type {
  AuthorizedMediaRead,
  MediaAttachmentRead,
  MediaOperations,
  UploadMediaRequest,
  CloneMediaRequest
} from './shared.contracts';
import {
  MEDIA_AUTHORIZATION,
} from './media.authorization';
import type {
  MediaAuthorization,
} from './media.authorization';
import {
  inspectMediaBytes,
  MediaValidationError,
} from './media.validation';
import type {
  MediaAssetRecord,
  MediaFileRecord,
} from './shared.types';



@Injectable()
export class MediaService implements MediaOperations {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,

    @InjectModel('MediaAsset')
    private readonly mediaAssetModel: Model<MediaAssetRecord>,

    @InjectModel('MediaFile')
    private readonly mediaFileModel: Model<MediaFileRecord>,

    @Inject(MEDIA_AUTHORIZATION)
    private readonly authorization: MediaAuthorization,
  ) {}

  async uploadAndAttach(
    request: UploadMediaRequest,
  ): Promise<MediaAttachmentRead> {
    // Check target permission before processing the upload.
    await this.authorization.assertCanAttach(
      request.actor,
      request.target,
    );

    let verified;

    try {
      verified =await inspectMediaBytes(
        request.bytes,
        request.declaredMimeType,
      );
    } catch (error) {
      if (error instanceof MediaValidationError) {
        throw new ApiException(400, error.code, error.message);
      }

      throw error;
    }

    const uploadedBy = this.toObjectId(request.actor.id);
    const targetId = this.toObjectId(request.target.id);

    const asset = await runDatabaseTransaction(
      this.connection,
      async (scope: TransactionScope) => {
        const session = transactionSession(
          this.connection,
          scope,
        );

        // Store the immutable binary file.
        const [createdFile] = await this.mediaFileModel.create(
          [{
            uploadedBy,
            bytes: request.bytes,
            mimeType: verified.mimeType,
            byteSize: verified.byteSize,
            contentHash: verified.contentHash,
          }],
          { session },
        );

        if (!createdFile) {
          throw new Error('Media file creation returned no record');
        }

        const extension =
          verified.mimeType === 'image/jpeg' ? 'jpg' : 'png';

        const storageKey = `${createdFile._id.toString()}.${extension}`;

        // Create the target-specific media association.
        const [createdAsset] = await this.mediaAssetModel.create(
          [{
            uploadedBy,
            uploadTargetKind: request.target.kind,
            uploadTargetId: targetId,
            fileId: createdFile._id,
            storageKey,
            mimeType: verified.mimeType,
            byteSize: verified.byteSize,
            contentHash: verified.contentHash,
          }],
          { session },
        );

        if (!createdAsset) {
          throw new Error('Media asset creation returned no record');
        }

        // The owning module updates its target in this transaction.
        await this.authorization.attachAsset(
          request.target,
          createdAsset._id.toString(),
          scope,
        );

        return createdAsset;
      },
    );

    return {
      assetId: asset._id.toString(),
url: `/api/media/${asset._id.toString()}?targetKind=${request.target.kind}&targetId=${request.target.id}`,      mimeType: verified.mimeType,
      byteSize: verified.byteSize,
    };
  }

  async readAuthorizedMedia(
  request: AuthorizedMediaRead,
): Promise<{
  bytes: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
}> {
    const asset = await this.mediaAssetModel.findOne({
      _id: this.toObjectId(request.assetId),
      uploadTargetKind: request.target.kind,
      uploadTargetId: this.toObjectId(request.target.id),
    }).lean();

    if (!asset || !asset.fileId) {
      throw new ApiException(
        404,
        'MEDIA_NOT_FOUND',
        'Media was not found',
      );
    }

    // Verify permission against the owning target.
    await this.authorization.assertCanRead(
      request.actor,
      request.target,
    );

    const file = await this.mediaFileModel
      .findById(asset.fileId)
      .lean();

    if (!file) {
      throw new ApiException(
        404,
        'MEDIA_NOT_FOUND',
        'Media was not found',
      );
    }

return {
  bytes: Buffer.from(file.bytes),
  mimeType: file.mimeType,
};  }
async cloneAndAttach(
  request: CloneMediaRequest,
): Promise<MediaAttachmentRead> {
  await this.authorization.assertCanRead(
    request.actor,
    request.source.target,
  );

  await this.authorization.assertCanAttach(
    request.actor,
    request.destination,
  );

  return runDatabaseTransaction(
    this.connection,
    async (scope: TransactionScope) => {
      const session = transactionSession(this.connection, scope);

      const sourceAsset = await this.mediaAssetModel.findOne({
        _id: this.toObjectId(request.source.assetId),
        uploadTargetKind: request.source.target.kind,
        uploadTargetId: this.toObjectId(request.source.target.id),
      }).session(session).lean();

      if (!sourceAsset || !sourceAsset.fileId) {
        throw new ApiException(
          404,
          'MEDIA_NOT_FOUND',
          'Source media was not found',
        );
      }

      const [createdAsset] = await this.mediaAssetModel.create(
        [{
          uploadedBy: this.toObjectId(request.actor.id),
          uploadTargetKind: request.destination.kind,
          uploadTargetId: this.toObjectId(request.destination.id),
          fileId: sourceAsset.fileId,
          storageKey: `${new Types.ObjectId().toString()}.${sourceAsset.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`,
          mimeType: sourceAsset.mimeType,
          byteSize: sourceAsset.byteSize,
          contentHash: sourceAsset.contentHash,
        }],
        { session },
      );

      if (!createdAsset) {
        throw new Error('Media asset creation returned no record');
      }

      await this.authorization.attachAsset(
        request.destination,
        createdAsset._id.toString(),
        scope,
      );

      return {
        assetId: createdAsset._id.toString(),
        url: `/api/media/${createdAsset._id.toString()}?targetKind=${request.destination.kind}&targetId=${request.destination.id}`,
        mimeType: createdAsset.mimeType,
        byteSize: createdAsset.byteSize,
      };
    },
  );
}
  async removeAttachment(
    request: AuthorizedMediaRead,
  ): Promise<void> {
   if (!request.actor) {
      throw new ApiException(
        401,
        'AUTHENTICATION_REQUIRED',
        'Authentication is required',
      );
    }

    await this.authorization.assertCanRemove(
      request.actor,
      request.target,
    );

    await runDatabaseTransaction(
      this.connection,
      async (scope: TransactionScope) => {
        const session = transactionSession(
          this.connection,
          scope,
        );

        const asset = await this.mediaAssetModel.findOneAndDelete(
          {
            _id: this.toObjectId(request.assetId),
            uploadTargetKind: request.target.kind,
            uploadTargetId: this.toObjectId(request.target.id),
          },
          { session },
        );

        if (!asset) {
          throw new ApiException(
            404,
            'MEDIA_NOT_FOUND',
            'Media was not found',
          );
        }

        // Remove the asset ID from the owning target.
        await this.authorization.detachAsset(
          request.target,
          asset._id.toString(),
          scope,
        );

        // Preserve the binary file if another asset still references it.
        if (asset.fileId) {
          const remainingReferences = await this.mediaAssetModel
            .exists({ fileId: asset.fileId })
            .session(session);

          if (!remainingReferences) {
            await this.mediaFileModel.deleteOne({
              _id: asset.fileId,
            }).session(session);
          }
        }
      },
    );
  }

  private toObjectId(value: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new ApiException(
        400,
        'INVALID_ID',
        'Invalid identifier',
      );
    }

    return new Types.ObjectId(value);
  }
}
