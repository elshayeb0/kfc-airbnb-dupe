import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReferenceController } from './reference.controller';
import { referenceDefinitions } from './reference.schemas';
import { ReferenceService } from './reference.service';

@Module({
  imports: [MongooseModule.forFeature(referenceDefinitions)],
  controllers: [ReferenceController],
  providers: [ReferenceService],
  exports: [ReferenceService],
})
export class ReferenceModule {}
