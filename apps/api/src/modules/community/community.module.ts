
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { communityDefinitions } from './persistence/community.schemas';
import { CommunityMediaProvider } from './community-media.provider';

@Module({
  imports: [
    MongooseModule.forFeature(communityDefinitions),
  ],
  providers: [
    CommunityMediaProvider,
  ],
  exports: [
    CommunityMediaProvider,
  ],
})
export class CommunityModule {}
