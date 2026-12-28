import { Logger, type INestApplication } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { IS_PUBLIC_KEY } from './common/decorators';
import {
  ProblemDetailsDto,
  ProblemDetailsErrorDto,
} from './common/dto/problem-details.dto';

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

const STATE_CHANGING_METHODS = new Set<string>([
  'post',
  'put',
  'patch',
  'delete',
]);

const openApiLogger = new Logger('OpenApiConfig');

type MutableRecord = Record<string, unknown>;

/**
 * Shared OpenAPI 3.1 DocumentBuilder configuration used by both
 * runtime `/api/docs` (`src/main.ts`) and offline contract export (`scripts/export-openapi.ts`).
 */
export function createOpenApiConfig(): Omit<OpenAPIObject, 'paths'> {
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
    .addTag('search', 'Global omnibox search across RBAC-authorized entities')
    .build();
}

function isPlainObject(value: unknown): value is MutableRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasNullBranch(branches: unknown[]): boolean {
  return branches.some(
    (branch) => isPlainObject(branch) && branch.type === 'null',
  );
}

function appendNullToEnumIfPresent(schema: MutableRecord): void {
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) {
    schema.enum = [...schema.enum, null];
  }
}

function normalizeSchemaNode(node: unknown): void {
  if (!isPlainObject(node)) {
    return;
  }

  // Normalize nested schema maps (keys are property/pattern names, values are schemas)
  for (const mapKey of ['properties', 'patternProperties', 'dependentSchemas']) {
    const schemaMap = node[mapKey];
    if (isPlainObject(schemaMap)) {
      for (const child of Object.values(schemaMap)) {
        normalizeSchemaNode(child);
      }
    }
  }

  // Normalize single or tuple schema keywords
  if (Array.isArray(node.items)) {
    for (const item of node.items) {
      normalizeSchemaNode(item);
    }
  } else if (isPlainObject(node.items)) {
    normalizeSchemaNode(node.items);
  }

  if (Array.isArray(node.prefixItems)) {
    for (const item of node.prefixItems) {
      normalizeSchemaNode(item);
    }
  }

  for (const singleKey of [
    'additionalProperties',
    'not',
    'if',
    'then',
    'else',
    'contains',
    'propertyNames',
  ]) {
    const sub = node[singleKey];
    if (isPlainObject(sub)) {
      normalizeSchemaNode(sub);
    }
  }

  for (const listKey of ['allOf', 'anyOf', 'oneOf']) {
    const arr = node[listKey];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        normalizeSchemaNode(item);
      }
    }
  }

  // Convert OpenAPI 3.0 boolean `nullable` keyword into strict OpenAPI 3.1 / JSON Schema 2020-12
  if (typeof node.nullable !== 'boolean') {
    return;
  }

  const isNullable = node.nullable;
  delete node.nullable;

  if (!isNullable) {
    return;
  }

  // 1. Direct `$ref` combined with `nullable: true` -> `anyOf: [{ $ref }, { type: 'null' }]`
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    delete node.$ref;
    if (node.type === 'object' && !node.properties && !node.additionalProperties) {
      delete node.type;
    }
    node.anyOf = [{ $ref: ref }, { type: 'null' }];
    return;
  }

  // 2. `@nestjs/swagger` nullable DTO reference shape (`{ nullable: true, type: 'object', allOf: [{ $ref }] }`)
  if (Array.isArray(node.allOf)) {
    const allOf = node.allOf;
    delete node.allOf;
    if (node.type === 'object' && !node.properties && !node.additionalProperties) {
      delete node.type;
    }
    if (
      allOf.length === 1 &&
      isPlainObject(allOf[0]) &&
      typeof allOf[0].$ref === 'string' &&
      Object.keys(allOf[0]).length === 1
    ) {
      node.anyOf = [allOf[0], { type: 'null' }];
    } else {
      node.anyOf = [{ allOf }, { type: 'null' }];
    }
    return;
  }

  // 3. Existing `anyOf` / `oneOf` union
  if (Array.isArray(node.anyOf)) {
    if (!hasNullBranch(node.anyOf)) {
      node.anyOf = [...node.anyOf, { type: 'null' }];
    }
    return;
  }

  if (Array.isArray(node.oneOf)) {
    if (!hasNullBranch(node.oneOf)) {
      node.oneOf = [...node.oneOf, { type: 'null' }];
    }
    return;
  }

  // 4. Scalar / object / array `type` string -> `type: [existingType, 'null']`
  if (typeof node.type === 'string') {
    if (node.type !== 'null') {
      node.type = [node.type, 'null'];
    }
    appendNullToEnumIfPresent(node);
    return;
  }

  // 5. Existing `type` array
  if (Array.isArray(node.type)) {
    if (!node.type.includes('null')) {
      node.type = [...node.type, 'null'];
    }
    appendNullToEnumIfPresent(node);
    return;
  }

  // 6. Typeless schema node with enum or empty constraint
  if (Array.isArray(node.enum)) {
    appendNullToEnumIfPresent(node);
    return;
  }

  node.anyOf = [{}, { type: 'null' }];
}

function normalizeMediaTypeMap(content: unknown): void {
  if (!isPlainObject(content)) {
    return;
  }
  for (const media of Object.values(content)) {
    if (isPlainObject(media) && 'schema' in media) {
      normalizeSchemaNode(media.schema);
    }
  }
}

function normalizeParameters(parameters: unknown): void {
  if (!Array.isArray(parameters)) {
    return;
  }
  for (const param of parameters) {
    if (!isPlainObject(param)) continue;
    if ('schema' in param) {
      normalizeSchemaNode(param.schema);
    }
    if ('content' in param) {
      normalizeMediaTypeMap(param.content);
    }
  }
}

function normalizeHeaders(headers: unknown): void {
  if (!isPlainObject(headers)) {
    return;
  }
  for (const header of Object.values(headers)) {
    if (!isPlainObject(header)) continue;
    if ('schema' in header) {
      normalizeSchemaNode(header.schema);
    }
    if ('content' in header) {
      normalizeMediaTypeMap(header.content);
    }
  }
}

function normalizeResponse(response: unknown): void {
  if (!isPlainObject(response)) {
    return;
  }
  if ('content' in response) {
    normalizeMediaTypeMap(response.content);
  }
  if ('headers' in response) {
    normalizeHeaders(response.headers);
  }
}

export interface NormalizeOpenApi31Options {
  /**
   * Set of OpenAPI `operationId`s corresponding to `@Public()` controllers/routes.
   * Operations in this set receive `security: []` unless explicitly overridden.
   */
  publicOperationIds?: ReadonlySet<string>;
}

/**
 * Post-processes a NestJS Swagger document into strict OpenAPI 3.1.0 / JSON Schema 2020-12:
 * - Converts all OAS 3.0 `nullable: true` nodes into `type: [T, 'null']` or `anyOf: [{ $ref }, { type: 'null' }]`
 * - Attaches default `security: [{ cookieAuth: [] }, { bearer: [] }]` on protected operations
 *   while preserving `security: []` on `@Public()` operations.
 */
export function normalizeOpenApi31Document(
  doc: OpenAPIObject,
  options: NormalizeOpenApi31Options = {},
): OpenAPIObject {
  doc.openapi = '3.1.0';

  const components = doc.components as MutableRecord | undefined;
  if (isPlainObject(components)) {
    if (isPlainObject(components.schemas)) {
      for (const schema of Object.values(components.schemas)) {
        normalizeSchemaNode(schema);
      }
    }
    if (isPlainObject(components.parameters)) {
      normalizeParameters(Object.values(components.parameters));
    }
    if (isPlainObject(components.headers)) {
      normalizeHeaders(components.headers);
    }
    if (isPlainObject(components.requestBodies)) {
      for (const rb of Object.values(components.requestBodies)) {
        if (isPlainObject(rb) && 'content' in rb) {
          normalizeMediaTypeMap(rb.content);
        }
      }
    }
    if (isPlainObject(components.responses)) {
      for (const res of Object.values(components.responses)) {
        normalizeResponse(res);
      }
    }
  }

  const publicOperationIds = options.publicOperationIds;
  const paths = doc.paths as MutableRecord | undefined;
  if (isPlainObject(paths)) {
    for (const pathItem of Object.values(paths)) {
      if (!isPlainObject(pathItem)) continue;

      if ('parameters' in pathItem) {
        normalizeParameters(pathItem.parameters);
      }

      for (const method of HTTP_METHODS) {
        const operation = pathItem[method];
        if (!isPlainObject(operation)) continue;

        if ('parameters' in operation) {
          normalizeParameters(operation.parameters);
        }

        if (isPlainObject(operation.requestBody) && 'content' in operation.requestBody) {
          normalizeMediaTypeMap(operation.requestBody.content);
        }

        if (isPlainObject(operation.responses)) {
          for (const response of Object.values(operation.responses)) {
            normalizeResponse(response);
          }
        }

        const opId =
          typeof operation.operationId === 'string'
            ? operation.operationId
            : undefined;
        const isPublicOp =
          (opId !== undefined && publicOperationIds?.has(opId) === true) ||
          (Array.isArray(operation.security) && operation.security.length === 0);

        const cookieSecurity = STATE_CHANGING_METHODS.has(method)
          ? { cookieAuth: [], csrfHeader: [] }
          : { cookieAuth: [] };

        if (isPublicOp) {
          operation.security = [];
        } else if (!Array.isArray(operation.security)) {
          operation.security = [cookieSecurity, { bearer: [] }];
        } else {
          const hasCookieAuth = operation.security.some(
            (req) => isPlainObject(req) && 'cookieAuth' in req,
          );
          const hasBearerAuth = operation.security.some(
            (req) => isPlainObject(req) && 'bearer' in req,
          );
          if (hasBearerAuth && !hasCookieAuth) {
            operation.security = [cookieSecurity, ...operation.security];
          }
        }
      }
    }
  }

  return doc;
}

function collectPublicOperationIds(app: INestApplication): Set<string> {
  const publicIds = new Set<string>();
  try {
    const modulesContainer = app.get(ModulesContainer);
    const reflector = app.get(Reflector);

    for (const moduleRef of modulesContainer.values()) {
      for (const wrapper of moduleRef.controllers.values()) {
        const metatype = wrapper.metatype;
        const instance = wrapper.instance;
        if (!metatype || !instance) continue;

        const prototype = Object.getPrototypeOf(instance) as Record<
          string,
          unknown
        > | null;
        if (!prototype) continue;

        for (const methodName of Object.getOwnPropertyNames(prototype)) {
          if (methodName === 'constructor') continue;
          const descriptor = Object.getOwnPropertyDescriptor(
            prototype,
            methodName,
          );
          const handler = descriptor?.value;
          if (typeof handler !== 'function') continue;

          const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
            handler,
            metatype,
          ]);
          if (isPublic) {
            publicIds.add(`${metatype.name}_${methodName}`);
          }
        }
      }
    }
  } catch (err) {
    // Fallback gracefully if called with a minimal mock INestApplication in unit tests
    const detail = err instanceof Error ? err.message : String(err);
    openApiLogger.warn(
      `Unable to inspect controller @Public() metadata: ${detail}`,
    );
  }
  return publicIds;
}

/**
 * Builds and normalizes the canonical NEXHR OpenAPI 3.1.0 specification.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const publicOperationIds = collectPublicOperationIds(app);
  const document = SwaggerModule.createDocument(app, createOpenApiConfig(), {
    extraModels: [ProblemDetailsDto, ProblemDetailsErrorDto],
  });

  // Ensure canonical RFC 9457 ProblemDetailsDto & ProblemDetailsErrorDto schemas win
  // deterministically regardless of NestJS module scan order.
  if (document.components?.schemas) {
    document.components.schemas.ProblemDetailsErrorDto = {
      type: 'object',
      properties: {
        field: {
          type: 'string',
          nullable: true,
          example: 'email',
        } as unknown as Record<string, unknown>,
        code: {
          type: 'string',
          nullable: true,
          example: 'INVALID_FORMAT',
        } as unknown as Record<string, unknown>,
        message: {
          type: 'string',
          example: 'Invalid email address.',
        },
      },
      required: ['message'],
    };
    document.components.schemas.ProblemDetailsDto = {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          example: 'https://docs.nexhr.io/problems/http-403',
        },
        title: {
          type: 'string',
          example: 'FORBIDDEN',
        },
        status: {
          type: 'number',
          example: 403,
        },
        detail: {
          type: 'string',
          example:
            'Access denied (DENIED_EXPLICIT_RULE) for payroll:cycles:approve.',
        },
        instance: {
          type: 'string',
          example: '/api/v1/payroll/cycles/123/approve',
        },
        errors: {
          type: 'array',
          items: {
            $ref: '#/components/schemas/ProblemDetailsErrorDto',
          },
        },
      },
      required: ['type', 'title', 'status', 'detail', 'instance'],
    };
  }

  return normalizeOpenApi31Document(document, { publicOperationIds });
}
