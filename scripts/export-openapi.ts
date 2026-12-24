import 'reflect-metadata';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import yaml from 'js-yaml';

interface RuntimeOpenApiBundle {
  AppModule: new () => unknown;
  buildOpenApiDocument: (app: INestApplication) => OpenAPIObject;
}

function loadRuntimeOpenApiBundle(): RuntimeOpenApiBundle {
  // Prefer compiled dist/ artifacts (rebuilt cleanly via `pnpm run build && tsx scripts/export-openapi.ts`)
  // because tsx (esbuild) omits TypeScript `design:paramtypes` decorator metadata required by NestJS DI,
  // and loading both AppModule + openapi.config from dist/ guarantees single DTO constructor identity.
  const distAppModulePath = join(process.cwd(), 'dist', 'app.module.js');
  const distOpenApiConfigPath = join(
    process.cwd(),
    'dist',
    'openapi.config.js',
  );

  if (existsSync(distAppModulePath) && existsSync(distOpenApiConfigPath)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const appMod = require(distAppModulePath) as {
      AppModule: new () => unknown;
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const openApiMod = require(distOpenApiConfigPath) as {
      buildOpenApiDocument: (app: INestApplication) => OpenAPIObject;
    };
    return {
      AppModule: appMod.AppModule,
      buildOpenApiDocument: openApiMod.buildOpenApiDocument,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const appMod = require('../src/app.module') as {
    AppModule: new () => unknown;
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const openApiMod = require('../src/openapi.config') as {
    buildOpenApiDocument: (app: INestApplication) => OpenAPIObject;
  };
  return {
    AppModule: appMod.AppModule,
    buildOpenApiDocument: openApiMod.buildOpenApiDocument,
  };
}

async function exportOpenApi(): Promise<void> {
  const { AppModule, buildOpenApiDocument } = loadRuntimeOpenApiBundle();

  // Disable logger noise while creating the app metadata graph.
  // No database connection is opened because PrismaService connects lazily on init/query.
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  app.setGlobalPrefix('api/v1');

  const document = buildOpenApiDocument(app);

  const jsonOutPath =
    process.env.OPENAPI_JSON_OUT ?? join(process.cwd(), 'dist', 'openapi.json');
  const yamlOutPath =
    process.env.OPENAPI_YAML_OUT ??
    join(process.cwd(), 'contracts', 'openapi-r1a-v1.yaml');

  mkdirSync(dirname(jsonOutPath), { recursive: true });
  writeFileSync(jsonOutPath, JSON.stringify(document, null, 2), 'utf8');

  mkdirSync(dirname(yamlOutPath), { recursive: true });
  writeFileSync(
    yamlOutPath,
    yaml.dump(document, { lineWidth: 120, noRefs: true }),
    'utf8',
  );

  const pathCount = Object.keys(document.paths ?? {}).length;
  console.log(
    `Exported OpenAPI 3.1 spec (${pathCount} paths) to ${jsonOutPath} and ${yamlOutPath}`,
  );

  try {
    await Promise.race([
      app.close(),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
  } catch {
    // Ignore lazy Redis/BullMQ teardown errors during offline schema export.
  }
  process.exit(0);
}

exportOpenApi().catch((err) => {
  console.error('Failed to export OpenAPI spec:', err);
  process.exit(1);
});
