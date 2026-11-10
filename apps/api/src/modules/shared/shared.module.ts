import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { sharedDefinitions } from './persistence/shared.schemas';

@Module({ imports: [MongooseModule.forFeature(sharedDefinitions)], exports: [] })
export class SharedModule {}
