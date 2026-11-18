import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountReadOperations, PublicAuthorSummary } from '../accounts/contracts';
import type { PostRecord } from './persistence/post.records';
import { canReadPost } from './post-rules';

/** BLG-05/06: in-domain parent lookup shared by the interaction operations; never exported from Community. */
@Injectable()
export class PostAccess {
  constructor(
    @InjectModel('Post') private readonly posts: Model<PostRecord>,
    @Inject(AccountsService) private readonly accounts: Pick<AccountReadOperations, 'readPublicAuthors'>,
  ) {}

  /**
   * BLG-05/06: the post must currently be public (Published, Visible, author not deactivated) to accept new interactions.
   * A missing, draft, hidden or deactivated-author post is the same 404, so its existence is not disclosed.
   */
  async requirePublicPost(postId: Types.ObjectId): Promise<PostRecord> {
    const record: PostRecord | null = await this.posts.findById(postId).lean<PostRecord>().exec();
    if (record === null) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
    const authorId: string = record.authorId.toHexString();
    const [author]: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors([authorId]);
    if (author === undefined) throw new Error('A stored post has an author that Accounts could not resolve');
    const readable: boolean = canReadPost(
      { authorId, publicationStatus: record.publicationStatus, moderationState: record.moderationState, authorDeactivated: !author.publicProfileVisible },
      null,
    );
    if (!readable) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
    return record;
  }
}
