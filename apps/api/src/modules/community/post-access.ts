import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountReadOperations, PublicAuthorSummary } from '../accounts/contracts';
import type { PostRecord } from './persistence/post.records';
import { canReadPost } from './post-rules';
import type { AuthorView } from './post-view';

/** A post the reader may open, with its author as the reader should see it. */
export interface ReadablePost {
  readonly record: PostRecord;
  readonly author: AuthorView;
}

/** BLG-02/05/06: in-domain parent lookup shared by the post and interaction operations; never exported from Community. */
@Injectable()
export class PostAccess {
  constructor(
    @InjectModel('Post') private readonly posts: Model<PostRecord>,
    @Inject(AccountsService) private readonly accounts: Pick<AccountReadOperations, 'readPublicAuthors'>,
  ) {}

  /**
   * BLG-02/05: the post if canReadPost lets this reader open it; a guest is null. A missing post and a post the reader
   * may not see are the same 404, so existence is not disclosed. A deactivated author is shown as "Deleted user".
   */
  async requireReadablePost(postId: Types.ObjectId, viewer: Actor | null): Promise<ReadablePost> {
    const record: PostRecord | null = await this.posts.findById(postId).lean<PostRecord>().exec();
    if (record === null) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
    const authorId: string = record.authorId.toHexString();
    const [author]: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors([authorId]);
    if (author === undefined) throw new Error('A stored post has an author that Accounts could not resolve');
    const readable: boolean = canReadPost(
      { authorId, publicationStatus: record.publicationStatus, moderationState: record.moderationState, authorDeactivated: !author.publicProfileVisible },
      viewer === null ? null : { id: viewer.id, isAdministrator: viewer.role === 'Administrator' },
    );
    if (!readable) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
    return { record, author: { id: author.publicProfileVisible ? author.accountId : null, name: author.displayName } };
  }

  /** BLG-05/06: new interactions need a currently public post (Published, Visible, author not deactivated), whoever asks. */
  async requirePublicPost(postId: Types.ObjectId): Promise<PostRecord> {
    return (await this.requireReadablePost(postId, null)).record;
  }
}
