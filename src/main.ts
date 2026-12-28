import 'reflect-metadata';
import { createRequire } from 'node:module';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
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

const DEFAULT_JSON_BODY_LIMIT = '1mb';
const RECRUITMENT_UPLOAD_JSON_LIMIT = '15mb';
const RECRUITMENT_UPLOAD_PATH_REGEX =
  /^\/api\/v1\/recruitment\/jobs\/[^/]+\/candidates\/upload\/?$/;

const platformExpressRequire = createRequire(
  require.resolve('@nestjs/platform-express'),
);
const { json: expressJson } = platformExpressRequire('express') as {
  json: (options?: { limit?: string }) => RequestHandler;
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
  // Route-scope the 15mb JSON body limit exclusively to base64 CV upload
  // (UploadCandidateBase64Dto: 10 MB decoded / ~13.3 MB base64); all other routes default to 1mb.
  const defaultJsonParser = expressJson({ limit: DEFAULT_JSON_BODY_LIMIT });
  const recruitmentUploadJsonParser = expressJson({
    limit: RECRUITMENT_UPLOAD_JSON_LIMIT,
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const pathname = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (
      req.method === 'POST' &&
      RECRUITMENT_UPLOAD_PATH_REGEX.test(pathname)
    ) {
      return recruitmentUploadJsonParser(req, res, next);
    }
    return defaultJsonParser(req, res, next);
  });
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
