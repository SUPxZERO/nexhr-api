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
  const parsed = Number(process.env.TRUST_PROXY_HOPS ?? 1);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1;
}

function resolveCorsOrigin(): string[] | boolean {
  const raw = process.env.CORS_ORIGIN?.trim();
  if (raw) {
    return raw
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
  return process.env.NODE_ENV === 'production'
    ? false
    : DEFAULT_DEV_CORS_ORIGINS;
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.enableShutdownHooks();
  app.set('trust proxy', resolveTrustProxyHops());
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: false,
      forbidNonWhitelisted: false,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableCors({
    origin: resolveCorsOrigin(),
    credentials: true,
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
  new Logger('Bootstrap').log(
    `nexhr-api listening on http://0.0.0.0:${port} (prefix /api/v1)`,
  );
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
  });
}
