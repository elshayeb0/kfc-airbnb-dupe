import type { TransactionScope } from '../../database/transaction';
import type { Actor } from '../accounts/actor';
import type { MediaTarget } from '../shared/shared.contracts';

/**
 * Community owns Post records and their imageAssetIds.
 * It is responsible for enforcing the maximum of 5 images per post.
 */
export interface CommunityMediaOperations {
  assertCanAttach(
    actor: Actor,
    target: MediaTarget,
  ): Promise<void>;

  assertCanRead(
    actor: Actor | null,
    target: MediaTarget,
  ): Promise<void>;

  assertCanRemove(
    actor: Actor,
    target: MediaTarget,
  ): Promise<void>;

  attachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void>;

  detachAsset(
    target: MediaTarget,
    assetId: string,
    scope: TransactionScope,
  ): Promise<void>;
}