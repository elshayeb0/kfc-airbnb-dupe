import { SharedModule } from '../shared/shared.module';
import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';
import { LikesController } from './likes.controller';
import { LikesService } from './likes.service';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { ModerationTargets } from './moderation-targets';
import { OwnCommentsController } from './own-comments.controller';
import { AuthorsController } from './authors.controller';
import { communityDefinitions } from './persistence/community.schemas';
import { PostAccess } from './post-access';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';
import { TagsController } from './tags.controller';
import { CommunityMediaProvider } from './community-media.provider';

@Module({})
export class CommunityModule {
  /** BLG-01: reuses the application's single configured Accounts registration, so authentication stays owned by Accounts. */
  static register(accounts: DynamicModule, itineraries: DynamicModule, hotels: DynamicModule): DynamicModule {
    return {
      module: CommunityModule,
      imports: [SharedModule, MongooseModule.forFeature(communityDefinitions), accounts, itineraries, hotels],
      controllers: [
        AuthorsController,
        PostsController,
        TagsController,
        LikesController,
        CommentsController,
        OwnCommentsController,
        ReportsController,
        ModerationController,
      ],
      providers: [
        PostsService,
        PostAccess,
        LikesService,
        CommentsService,
        ReportsService,
        ModerationService,
        ModerationTargets,
        CommunityMediaProvider,
      ],
      exports: [CommunityMediaProvider],
    };
  }
}