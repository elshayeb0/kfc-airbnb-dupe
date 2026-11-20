import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import type { MediaAttachmentRead } from './shared.contracts';
import type { MediaAssetRecord, MediaTargetKind } from './shared.types';

export interface MediaAttachmentTarget {
  readonly id: Types.ObjectId;
  readonly assetIds: readonly Types.ObjectId[];
}

export function mediaAttachmentView(
  kind: MediaTargetKind,
  targetId: string,
  id: string,
  asset: Pick<MediaAttachmentRead, 'mimeType' | 'byteSize'>,
): MediaAttachmentRead {
  return { id, url: `/api/media/${kind}/${targetId}/${id}`, mimeType: asset.mimeType, byteSize: asset.byteSize };
}

@Injectable()
export class MediaAttachmentReader {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('MediaAsset') private readonly assets: Model<MediaAssetRecord>,
  ) {}

  async readOne(kind: MediaTargetKind, target: MediaAttachmentTarget, scope: TransactionScope | null): Promise<readonly MediaAttachmentRead[]> {
    return (await this.read(kind, [target], scope)).get(target.id.toHexString()) ?? [];
  }

  /** GEN-08: resolve metadata for target records the caller already authorized. The URL checks access again when read. */
  async read(
    kind: MediaTargetKind,
    targets: readonly MediaAttachmentTarget[],
    scope: TransactionScope | null,
  ): Promise<ReadonlyMap<string, readonly MediaAttachmentRead[]>> {
    const ids: Types.ObjectId[] = targets.flatMap(target => target.assetIds);
    const records = ids.length === 0 ? [] : await this.assets.find({
      _id: { $in: ids }, uploadTargetKind: kind, uploadTargetId: { $in: targets.map(target => target.id) }, fileId: { $ne: null },
    }).select({ uploadTargetId: 1, mimeType: 1, byteSize: 1 })
      .session(scope === null ? null : transactionSession(this.connection, scope)).lean().exec();
    const byId = new Map(records.map(record => [record._id.toHexString(), record] as const));
    return new Map(targets.map(target => {
      const targetId: string = target.id.toHexString();
      const views: MediaAttachmentRead[] = [];
      for (const assetId of target.assetIds) {
        const id: string = assetId.toHexString();
        const asset = byId.get(id);
        // An association removed after the owning record was read is no longer visible.
        if (asset?.uploadTargetId.equals(target.id)) views.push(mediaAttachmentView(kind, targetId, id, asset));
      }
      return [targetId, views] as const;
    }));
  }
}
