import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { paymentDefinitions } from './persistence/payments.schemas';

@Module({ imports: [MongooseModule.forFeature(paymentDefinitions)], exports: [] })
export class PaymentsModule {}
