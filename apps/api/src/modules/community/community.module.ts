import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SharedModule } from '../shared/shared.module';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';
import { LikesController } from './likes.controller';
import { LikesService } from './likes.service';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { OwnCommentsController } from './own-comments.controller';
import { communityDefinitions } from './persistence/community.schemas';
import { PostAccess } from './post-access';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { TagsController } from './tags.controller';

@Module({})
export class CommunityModule {
  /** BLG-01: reuses the application's single configured Accounts registration, so authentication stays owned by Accounts. */
  static register(accounts: DynamicModule): DynamicModule {
    return {
      module: CommunityModule,
      imports: [MongooseModule.forFeature(communityDefinitions), accounts, SharedModule],
      controllers: [PostsController, TagsController, LikesController, CommentsController, OwnCommentsController, ReportsController, ModerationController],
      providers: [PostsService, PostAccess, LikesService, CommentsService, ReportsService, ModerationService],
      exports: [],
    };
  }
}