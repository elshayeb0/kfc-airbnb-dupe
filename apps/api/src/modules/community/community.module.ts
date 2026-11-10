import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { communityDefinitions } from './persistence/community.schemas';

@Module({ imports: [MongooseModule.forFeature(communityDefinitions)], exports: [] })
export class CommunityModule {}
