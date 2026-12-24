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

function loadExtraModels(): Array<new () => unknown> {
  const distDtoPath = join(
    process.cwd(),
    'dist',
    'common',
    'dto',
    'problem-details.dto.js',
  );
  if (existsSync(distDtoPath)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(distDtoPath) as {
      ProblemDetailsDto: new () => unknown;
    };
    return [mod.ProblemDetailsDto];
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('../src/common/dto/problem-details.dto') as {
    ProblemDetailsDto: new () => unknown;
  };
  return [mod.ProblemDetailsDto];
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
      { type: 'apiKey', name: 'nexhr_access', in: 'cookie' },
      'cookieAuth',
    )
    .addApiKey(
      { type: 'apiKey', name: 'X-CSRF-Token', in: 'header' },
      'csrfHeader',
    )
    .addApiKey(
      { type: 'apiKey', name: 'Idempotency-Key', in: 'header' },
      'idempotency-key',
    )
    .addTag('health', 'Service health and readiness probes')
    .addTag('auth-iam', 'Authentication, sessions, MFA, and WebAuthn')
    .addTag('rbac', 'Role-based access control and permission rules')
    .addTag('tenants', 'Multi-tenant organization settings and provisioning')
    .addTag('branches', 'Branch offices and geofence locations')
    .addTag('departments', 'Department hierarchy and cost centers')
    .addTag('employees', 'Employee master records and profiles')
    .addTag('contracts', 'Employment contracts and compensation history')
    .addTag('schedules', 'Work shifts, rosters, and daily schedules')
    .addTag('attendance', 'Time punches, QR tokens, summaries, and exceptions')
    .addTag('leave-holidays', 'Leave types, balances, requests, and holidays')
    .addTag('payroll-compliance', 'Payroll cycles, payslips, tax, NSSF, and FX')
    .addTag('recruitment', 'Job requisitions, candidates, and evaluations')
    .addTag(
      'dynamic-config-audit',
      'Custom fields, workflow policies, formulas, and WORM audit trail',
    )
    .addTag('audit-logs', 'Audit log querying and inspection')
    .addTag('integrations', 'Biometric devices, Telegram, and webhooks')
    .build();
}

async function exportOpenApi(): Promise<void> {
  const AppModule = loadAppModule();
  const extraModels = loadExtraModels();
  // Disable logger noise while creating the app metadata graph.
  // No database connection is opened because PrismaService connects lazily on init/query.
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  app.setGlobalPrefix('api/v1');

  const document = SwaggerModule.createDocument(app, createOpenApiConfig(), {
    extraModels,
  });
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
