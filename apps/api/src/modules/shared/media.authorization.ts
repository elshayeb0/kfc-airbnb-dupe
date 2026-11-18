
import type { MediaTargetOperations } from './shared.contracts';

/**
 * Shared uses this capability to delegate authorization and
 * attachment changes to the modules that own media targets.
 */
export type MediaAuthorization = MediaTargetOperations;
export const MEDIA_AUTHORIZATION = Symbol('MEDIA_AUTHORIZATION');
