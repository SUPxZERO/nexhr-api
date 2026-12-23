import 'reflect-metadata';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import yaml from 'js-yaml';

function loadAppModule(): new () => unknown {
  // Prefer compiled dist/app.module.js because tsx (esbuild) does not emit
  // TypeScript design:paramtypes decorator metadata required by NestJS DI.
  const distAppModulePath = join(process.cwd(), 'dist', 'app.module.js');
  if (existsSync(distAppModulePath)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(distAppModulePath) as { AppModule: new () => unknown };
    return mod.AppModule;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('../src/app.module') as { AppModule: new () => unknown };
  return mod.AppModule;
}

function createOpenApiConfig() {
  return new DocumentBuilder()
    .setTitle('NEXHR API')
    .setDescription(
      'Multi-tenant HRIS REST API (OpenAPI 3.1) following the 5-layer modular monolith architecture on Railway.',
    )
    .setVersion('1.0.0')
    .setOpenAPIVersion('3.1.0')
    .addServer('http://localhost:4000', 'Local development server')
    .addServer('https://api.nexhr.io', 'Production API server')
    .addBearerAuth()
    .addApiKey(
      { type: 'apiKey', name: 'Idempotency-Key', in: 'header' },
      'idempotency-key',
    )
    .build();
}

async function exportOpenApi(): Promise<void> {
  const AppModule = loadAppModule();
  // Disable logger noise while creating the app metadata graph.
  // No database connection is opened because PrismaService connects lazily on init/query.
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  app.setGlobalPrefix('api/v1');

  const document = SwaggerModule.createDocument(app, createOpenApiConfig());
  const distDir = join(process.cwd(), 'dist');
  const jsonOutPath = join(distDir, 'openapi.json');
  const contractsDir = join(process.cwd(), 'contracts');
  const yamlOutPath = join(contractsDir, 'openapi-r1a-v1.yaml');

  mkdirSync(distDir, { recursive: true });
  writeFileSync(jsonOutPath, JSON.stringify(document, null, 2), 'utf8');

  mkdirSync(contractsDir, { recursive: true });
  writeFileSync(
    yamlOutPath,
    yaml.dump(document, { lineWidth: 120, noRefs: true }),
    'utf8',
  );

  const pathCount = Object.keys(document.paths ?? {}).length;
  console.log(
    `Exported OpenAPI 3.1 spec (${pathCount} paths) to ${jsonOutPath} and ${yamlOutPath}`,
  );

  await app.close();
}

exportOpenApi().catch((err) => {
  console.error('Failed to export OpenAPI spec:', err);
  process.exit(1);
});
