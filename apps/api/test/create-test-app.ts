import type { Server } from 'node:http';
import { VersioningType, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { AppConfigService } from '../src/config/config.module';
import { AllExceptionsFilter } from '../src/common/errors/all-exceptions.filter';
import { buildValidationPipe } from '../src/common/validation';

/**
 * Boots the full application configured exactly as main.ts does — same global
 * prefix, versioning, validation pipe (incl. forbidNonWhitelisted), and error
 * filter — so e2e tests exercise production behaviour, not a looser variant.
 */
export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1', prefix: 'v' });
  const config = app.get(AppConfigService);
  app.useBodyParser('json', { limit: config.jsonBodyLimitBytes });
  app.useBodyParser('urlencoded', { limit: config.jsonBodyLimitBytes, extended: true });
  app.useGlobalPipes(buildValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  // Listening once: supertest otherwise opens (and closes) a server per request,
  // which under load resets connections (read ECONNRESET / socket hang up).
  await app.listen(0, '127.0.0.1');
  // A beforeAll that runs out of time leaves afterAll no app to close. The
  // server must not then keep jest from exiting when the run is done.
  (app.getHttpServer() as Server).unref();
  return app;
}
