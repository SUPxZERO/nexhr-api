import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '../src/app.module';
import { buildOpenApiConfig } from '../src/main';

async function exportOpenApi(): Promise<void> {
  // Disable abortOnError and logger noise while creating the app metadata graph.
  // No database connection is opened because PrismaService connects lazily on init/query.
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });

  const document = SwaggerModule.createDocument(app, buildOpenApiConfig());
  const outDir = join(process.cwd(), 'dist');
  const outPath = join(outDir, 'openapi.json');

  mkdirSync(outDir, { recursive: true });
  writeFileSync(outPath, JSON.stringify(document, null, 2), 'utf8');
  console.log(`Exported OpenAPI 3.1 spec to ${outPath}`);

  await app.close();
}

exportOpenApi().catch((err) => {
  console.error('Failed to export OpenAPI spec:', err);
  process.exit(1);
});
