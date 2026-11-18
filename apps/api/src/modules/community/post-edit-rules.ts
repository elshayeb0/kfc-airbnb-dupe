/** BLG-04/08: pure post-edit rules; no database. The caller supplies the server time. */

type PublicationStatus = 'Draft' | 'Published';

/** BLG-04/08: the validated and already normalized fields a client asked to change; at least one is present. */
export interface PostEditInput {
  readonly title?: string;
  readonly body?: string;
  readonly tags?: readonly string[];
  readonly publicationStatus?: PublicationStatus;
}

/** The stored post facts an edit can depend on. */
export interface EditablePostFacts {
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly publicationStatus: PublicationStatus;
  readonly publishedAt: Date | null;
}

/** Fields to write; an empty object means the edit changes nothing. Moderation state is never part of it. */
export interface PostEditChanges {
  readonly title?: string;
  readonly body?: string;
  readonly tags?: readonly string[];
  readonly publicationStatus?: PublicationStatus;
  readonly publishedAt?: Date;
}

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag: string, index: number): boolean => tag === right[index]);
}

/**
 * BLG-04/08: only fields that differ from the stored post are written.
 * publishedAt is the first publication time: it is set only when a never-published post is published,
 * and unpublishing or republishing never clears or resets it.
 */
export function decidePostEdit(current: EditablePostFacts, input: PostEditInput, now: Date): PostEditChanges {
  const firstPublication: boolean = input.publicationStatus === 'Published' && current.publishedAt === null;
  return {
    ...(input.title === undefined || input.title === current.title ? {} : { title: input.title }),
    ...(input.body === undefined || input.body === current.body ? {} : { body: input.body }),
    ...(input.tags === undefined || sameTags(input.tags, current.tags) ? {} : { tags: [...input.tags] }),
    ...(input.publicationStatus === undefined || input.publicationStatus === current.publicationStatus ? {} : { publicationStatus: input.publicationStatus }),
    ...(firstPublication ? { publishedAt: now } : {}),
  };
}
