import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { AppConfig } from './platform/config';
import { correlate, HttpErrorFilter, verifyOrigin } from './platform/http';
export async function createApplication(config: AppConfig): Promise<INestApplication> {
  const app: INestApplication = await NestFactory.create(AppModule.register(config), { logger: ['error', 'warn'], abortOnError: false });
  app.setGlobalPrefix('api');
  app.use(correlate);
  app.use(cookieParser());
  app.use(verifyOrigin([config.webOrigin, config.apiOrigin]));
  app.enableCors({ origin: [config.webOrigin, config.apiOrigin], credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: false } }));
  app.useGlobalFilters(new HttpErrorFilter());
  app.enableShutdownHooks();
  const swagger = new DocumentBuilder().setTitle('GIU Airbnb API').setDescription('Foundation contracts; unfinished domain workflows are not exposed.').setVersion('0.1.0').addCookieAuth('__Host-travel_access').build();
  const document = SwaggerModule.createDocument(app, swagger);
  SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: 'api/openapi.json' });
  return app;
}
