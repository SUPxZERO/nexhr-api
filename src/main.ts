import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import {
  parseTrustProxyHops,
  setActiveServiceProfile,
  validateEnv,
} from './core/config/env.schema';
import {
  buildOpenApiDocument,
  createOpenApiConfig,
  normalizeOpenApi31Document,
} from './openapi.config';

// Safe BigInt JSON serialization (e.g. WORM audit tenantSeq, BIGINT counters)
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON =
  function (): string {
    return this.toString();
  };

const DEFAULT_DEV_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

export {
  buildOpenApiDocument,
  createOpenApiConfig,
  createOpenApiConfig as buildOpenApiConfig,
  normalizeOpenApi31Document,
};

function resolveTrustProxyHops(): number {
  return parseTrustProxyHops(process.env.TRUST_PROXY_HOPS);
}

function resolveCorsOrigin(): string[] | boolean {
  const raw = process.env.CORS_ORIGIN?.trim();
  if (raw) {
    const origins = raw
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0 && origin !== '*');
    if (origins.length > 0) {
      return origins;
    }
    return false;
  }
  return process.env.NODE_ENV === 'production'
    ? false
    : DEFAULT_DEV_CORS_ORIGINS;
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  setActiveServiceProfile('api');
  validateEnv(process.env, 'api');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });

  app.enableShutdownHooks();
  app.set('trust proxy', resolveTrustProxyHops());
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.use(cookieParser());
  // 15mb JSON limit preserves UploadCandidateBase64Dto (10 MB decoded / ~13.3 MB base64).
  app.useBodyParser('json', { limit: '15mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '1mb' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableCors({
    origin: resolveCorsOrigin(),
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'Idempotency-Key',
    ],
  });

  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.ENABLE_SWAGGER === 'true'
  ) {
    const document = buildOpenApiDocument(app);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
  logger.log(
    `nexhr-api listening on http://0.0.0.0:${port} (prefix /api/v1)`,
  );
}

if (require.main === module) {
  bootstrap().catch((err) => {
    const logger = new Logger('Bootstrap');
    const message = err instanceof Error ? err.message : String(err);
    const trace = err instanceof Error ? err.stack : undefined;
    logger.error(`Fatal startup error: ${message}`, trace);
    process.exit(1);
  });
}
