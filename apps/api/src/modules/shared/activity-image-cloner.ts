import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { MediaAttachmentTarget } from './media-attachment.reader';
import type { MediaAssetRecord } from './shared.types';

@Injectable()
export class ActivityImageCloner {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('MediaAsset') private readonly assets: Model<MediaAssetRecord>,
  ) {}

  /** ITN-21/GEN-08: copy the authorized source activity's associations, sharing immutable image bytes in the clone transaction. */
  async copy(source: MediaAttachmentTarget, activityId: Types.ObjectId, ownerId: Types.ObjectId, scope: TransactionScope): Promise<Types.ObjectId[]> {
    if (source.assetIds.length === 0) return [];
    const session: ClientSession = transactionSession(this.connection, scope);
    const sourceAssets = await this.assets.find({
      _id: { $in: source.assetIds }, uploadTargetKind: 'Activity', uploadTargetId: source.id, fileId: { $ne: null },
    }).session(session).lean().exec();
    const byId = new Map(sourceAssets.map(asset => [asset._id.toHexString(), asset] as const));
    const copies: Array<MediaAssetRecord & { _id: Types.ObjectId }> = source.assetIds.map((assetId: Types.ObjectId) => {
      const asset = byId.get(assetId.toHexString());
      if (!asset?.fileId) throw new ApiException(409, 'STATE_CONFLICT', 'The source activity has an unavailable image association');
      const id: Types.ObjectId = new Types.ObjectId();
      const extension: 'jpg' | 'png' = asset.mimeType === 'image/jpeg' ? 'jpg' : 'png';
      return {
        _id: id, uploadedBy: ownerId, uploadTargetKind: 'Activity', uploadTargetId: activityId,
        fileId: asset.fileId, storageKey: `${id.toHexString()}.${extension}`, mimeType: asset.mimeType,
        byteSize: asset.byteSize, contentHash: asset.contentHash,
      };
    });
    await this.assets.insertMany(copies, { session });
    return copies.map(copy => copy._id);
  }
}
