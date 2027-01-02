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
  assertNoPrototypePollution,
  buildHelmetOptions,
  PERMISSIONS_POLICY_HEADER,
  PROTOTYPE_POLLUTION_ERROR_CODE,
  PrototypePollutionError,
  prototypePollutionJsonReviver,
  resolveCorsOrigins,
  sanitizeProblemInstancePath,
} from './core/config/http-security.config';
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
const URLENCODED_PARAMETER_LIMIT = 1000;
const CORS_PREFLIGHT_MAX_AGE_SECONDS = 600;
export const CORS_EXPOSED_HEADERS = [
  'Content-Disposition',
  'Content-Length',
  'X-Request-Id',
  'X-WORM-Chain-Head',
  'X-Snapshot-Frozen-Hash',
  'ETag',
] as const;
const HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HTTP_HEADERS_TIMEOUT_MS = 66_000;
const SWAGGER_DOCS_PATH_REGEX = /^\/api\/docs(?:\/|$)/;
const RECRUITMENT_UPLOAD_PATH_REGEX =
  /^\/api\/v1\/recruitment\/jobs\/[^/]+\/candidates\/upload\/?$/;

const platformExpressRequire = createRequire(
  require.resolve('@nestjs/platform-express'),
);
const { json: expressJson, urlencoded: expressUrlencoded } =
  platformExpressRequire('express') as {
    json: (options?: {
      limit?: string;
      strict?: boolean;
      reviver?: (key: string, value: unknown) => unknown;
    }) => RequestHandler;
    urlencoded: (options?: {
      extended?: boolean;
      limit?: string;
      parameterLimit?: number;
    }) => RequestHandler;
  };

export {
  buildOpenApiDocument,
  createOpenApiConfig,
  createOpenApiConfig as buildOpenApiConfig,
  normalizeOpenApi31Document,
};

function resolveTrustProxyHops(): number {
  return parseTrustProxyHops(process.env.TRUST_PROXY_HOPS);
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  setActiveServiceProfile('api');
  validateEnv(process.env, 'api');

  const isProduction = process.env.NODE_ENV === 'production';
  const swaggerEnabled =
    !isProduction || process.env.ENABLE_SWAGGER === 'true';

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });

  app.enableShutdownHooks();
  app.disable('x-powered-by');
  app.set('trust proxy', resolveTrustProxyHops());
  app.setGlobalPrefix('api/v1');

  const apiHelmet = helmet(
    buildHelmetOptions({ isProduction, isSwaggerRoute: false }),
  );
  const swaggerHelmet = swaggerEnabled
    ? helmet(buildHelmetOptions({ isProduction, isSwaggerRoute: true }))
    : apiHelmet;

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY_HEADER);
    const pathname = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (swaggerEnabled && SWAGGER_DOCS_PATH_REGEX.test(pathname)) {
      return swaggerHelmet(req, res, next);
    }
    return apiHelmet(req, res, next);
  });

  // Register CORS before body parsers & error middlewares so cross-origin 400/413
  // RFC 9457 responses always carry Access-Control-Allow-Origin headers.
  app.enableCors({
    origin: resolveCorsOrigins(process.env),
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'Idempotency-Key',
    ],
    exposedHeaders: [...CORS_EXPOSED_HEADERS],
    maxAge: CORS_PREFLIGHT_MAX_AGE_SECONDS,
  });

  app.use(cookieParser());
  // Route-scope the 15mb JSON body limit exclusively to base64 CV upload
  // (UploadCandidateBase64Dto: 10 MB decoded / ~13.3 MB base64); all other routes default to 1mb.
  const defaultJsonParser = expressJson({
    limit: DEFAULT_JSON_BODY_LIMIT,
    strict: true,
    reviver: prototypePollutionJsonReviver,
  });
  const recruitmentUploadJsonParser = expressJson({
    limit: RECRUITMENT_UPLOAD_JSON_LIMIT,
    strict: true,
    reviver: prototypePollutionJsonReviver,
  });
  const urlencodedParser = expressUrlencoded({
    extended: true,
    limit: DEFAULT_JSON_BODY_LIMIT,
    parameterLimit: URLENCODED_PARAMETER_LIMIT,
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
  app.use(urlencodedParser);

  // Defense-in-depth prototype pollution guard across urlencoded bodies and query parameters
  app.use((req: Request, _res: Response, next: NextFunction) => {
    try {
      assertNoPrototypePollution(req.body);
      assertNoPrototypePollution(req.query);
      next();
    } catch (err) {
      next(err);
    }
  });

  // Translate Express body-parser & prototype-pollution middleware errors into RFC 9457 JSON
  app.use(
    (
      err: unknown,
      req: Request,
      res: Response,
      next: NextFunction,
    ): void => {
      if (!err || typeof err !== 'object') {
        next(err);
        return;
      }
      const errObj = err as {
        status?: number;
        statusCode?: number;
        type?: string;
        code?: string;
      };
      const instance = sanitizeProblemInstancePath(req.originalUrl ?? req.url);

      if (
        err instanceof PrototypePollutionError ||
        errObj.code === PROTOTYPE_POLLUTION_ERROR_CODE
      ) {
        res.status(400).type('application/problem+json').json({
          type: 'https://docs.nexhr.io/problems/invalid-payload',
          title: 'Bad Request',
          status: 400,
          detail: 'Request payload contains forbidden object keys.',
          instance,
        });
        return;
      }

      if (
        errObj.type === 'entity.too.large' ||
        errObj.status === 413 ||
        errObj.statusCode === 413
      ) {
        res.status(413).type('application/problem+json').json({
          type: 'https://docs.nexhr.io/problems/payload-too-large',
          title: 'Payload Too Large',
          status: 413,
          detail: 'Request payload exceeds the maximum allowed size.',
          instance,
        });
        return;
      }

      if (errObj.type === 'entity.parse.failed') {
        res.status(400).type('application/problem+json').json({
          type: 'https://docs.nexhr.io/problems/malformed-json',
          title: 'Bad Request',
          status: 400,
          detail: 'Malformed JSON request body.',
          instance,
        });
        return;
      }

      next(err);
    },
  );

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new ProblemDetailsFilter());

  if (swaggerEnabled) {
    const document = buildOpenApiDocument(app);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = Number(process.env.PORT ?? 4000);
  const server = await app.listen(port, '0.0.0.0');
  if (server && typeof server === 'object') {
    const httpServer = server as {
      keepAliveTimeout?: number;
      headersTimeout?: number;
    };
    httpServer.keepAliveTimeout = HTTP_KEEP_ALIVE_TIMEOUT_MS;
    httpServer.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
  }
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
