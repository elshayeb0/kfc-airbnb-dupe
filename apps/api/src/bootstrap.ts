import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { AppConfig } from './platform/config';
import { createConnection } from 'mongoose';
import { assertEvaluationIdentityReady, readEvaluationIdentity } from './setup/evaluation/identity';
import { correlate, createRequestValidationPipe, HttpErrorFilter, verifyOrigin } from './platform/http';
export async function createApplication(config: AppConfig, evaluationEnv: NodeJS.ProcessEnv = process.env): Promise<INestApplication> {
  // Before module construction or workers, validate the non-test target using a read-only connection.
  if (config.database && config.environment !== 'test') {
    const expected = readEvaluationIdentity(config.database.name, evaluationEnv);
    const connection = createConnection(config.database.uri, { dbName: config.database.name, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
    try { await connection.asPromise(); await assertEvaluationIdentityReady(connection, expected); }
    finally { await connection.close(); }
  }
  const app: NestExpressApplication = await NestFactory.create<NestExpressApplication>(AppModule.register(config), { logger: ['error', 'warn'], abortOnError: false, rawBody: true, bodyParser: false });
  configureApplication(app, config);
  return app;
}
/**
 * Shared HTTP pipeline (prefix, correlation, body limits, cookies, Origin/webhook checks, CORS,
 * validation, error format, Swagger). Tests reuse it for modules composed with test-only providers.
 * The application must be created with `rawBody: true, bodyParser: false`.
 */
export function configureApplication(app: NestExpressApplication, config: AppConfig): void {
  app.setGlobalPrefix('api');
  app.use(correlate);
  app.useBodyParser('json', { limit: '100kb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '100kb' });
  app.use(cookieParser());
  app.use(verifyOrigin([config.webOrigin, config.apiOrigin], config.stripeWebhookSecret));
  app.enableCors({ origin: [config.webOrigin, config.apiOrigin], credentials: true });
  app.useGlobalPipes(createRequestValidationPipe());
  app.useGlobalFilters(new HttpErrorFilter());
  app.enableShutdownHooks();
  const swagger = new DocumentBuilder().setTitle('GIU Airbnb API').setDescription('Milestone 1 backend for accounts, bookings, itineraries, community, and Shared services.').setVersion('0.1.0').addCookieAuth('__Host-travel_access').build();
  const document = SwaggerModule.createDocument(app, swagger);
  SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: 'api/openapi.json' });
}
