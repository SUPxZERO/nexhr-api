import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { catchError, from, mergeMap, Observable, of, throwError } from 'rxjs';
import {
  TENANT_ID_CLS_KEY,
  TenantPrismaService,
} from '../../core/prisma/tenant-prisma.service';
import { assertNoPrototypePollution } from '../utils/prototype-pollution.util';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IN_PROGRESS_STATUS_CODE = 0;

/**
 * Auth endpoints that issue/clear session cookies or user-private MFA secrets
 * MUST bypass response-body replay so Set-Cookie headers are never dropped
 * and cross-session auth artifacts are never cached in idempotency_records.
 */
const BYPASSED_AUTH_PATH_RE =
  /^(?:\/api\/v\d+)?\/auth\/(?:login|refresh|logout|switch-tenant|totp\/setup|webauthn(?:\/.*)?)$/i;

export function isBypassedAuthEndpoint(rawPath: string): boolean {
  const withoutQuery = (rawPath || '/').split('?')[0].trim();
  const normalized = withoutQuery.replace(/\/+$/, '') || '/';
  return BYPASSED_AUTH_PATH_RE.test(normalized);
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = canonicalize(record[key]);
  }
  return sorted;
}

export function computeRequestHash(
  method: string,
  path: string,
  body: unknown,
  userId?: string | null,
): string {
  const payload = JSON.stringify(
    canonicalize({
      userId: userId ?? 'anonymous',
      method: method.toUpperCase(),
      path,
      body: body ?? null,
    }),
  );
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isBinaryResponse(value: unknown): boolean {
  return (
    value instanceof StreamableFile ||
    Buffer.isBuffer(value) ||
    value instanceof Uint8Array
  );
}

/**
 * DI-managed PostgreSQL-backed Idempotency-Key interceptor for mutating HTTP requests.
 *
 * - Non-mutating requests, requests without `Idempotency-Key`, and `/api/v1/auth/*`
 *   cookie-issuing / MFA-setup endpoints pass through untouched.
 * - Includes `userId` in `computeRequestHash` so two users in the same tenant
 *   can never replay each other's responses on colliding idempotency keys.
 * - Acquires an atomic `IN_PROGRESS` lock row (`statusCode = 0`) scoped by `(tenantId, idempotencyKey)`.
 * - Fails closed (`503 ServiceUnavailableException`) on non-`P2002` database errors.
 * - Concurrent duplicate requests receive RFC 9457 `409 Conflict`.
 * - Payload/actor hash mismatches receive RFC 9457 `409 Conflict`.
 * - Completed requests replay the stored status & JSON body.
 * - `StreamableFile` / `Buffer` responses skip JSON serialization safely.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly cls: ClsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<
      Request & {
        idempotencyKey?: string;
        user?: { tenantId?: string; userId?: string };
      }
    >();
    const response = http.getResponse<Response>();

    if (!request) {
      return next.handle();
    }

    // Reject prototype-pollution keys (__proto__, constructor, prototype) on raw
    // parsed request inputs BEFORE ValidationPipe / class-transformer can strip them.
    assertNoPrototypePollution(request.body, 'body');
    assertNoPrototypePollution(request.query, 'query');
    assertNoPrototypePollution(request.params, 'params');

    if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
      return next.handle();
    }

    const rawUrl = request.originalUrl ?? request.url ?? request.path ?? '/';
    if (isBypassedAuthEndpoint(rawUrl)) {
      return next.handle();
    }

    const key = request.header('idempotency-key')?.trim();
    if (!key) {
      return next.handle();
    }

    if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH || hasControlChars(key)) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-idempotency-key',
        title: 'Invalid Idempotency-Key',
        detail: `Idempotency-Key must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters or contain control characters.`,
      });
    }

    response?.setHeader('Idempotency-Key', key);
    request.idempotencyKey = key;

    const tenantId =
      this.cls.get<string>(TENANT_ID_CLS_KEY) ?? request.user?.tenantId;
    if (!tenantId) {
      return next.handle();
    }

    const userId =
      this.cls.get<string>('userId') ?? request.user?.userId ?? 'anonymous';
    const requestPath = rawUrl.slice(0, 255);
    const requestMethod = request.method.toUpperCase();
    const requestHash = computeRequestHash(
      requestMethod,
      rawUrl,
      request.body,
      userId,
    );

    return from(
      this.acquireLockOrReadExisting({
        tenantId,
        idempotencyKey: key,
        requestMethod,
        requestPath,
        requestHash,
      }),
    ).pipe(
      mergeMap((lockResult) => {
        if (lockResult.action === 'replay') {
          response?.status(lockResult.statusCode);
          response?.setHeader('Idempotency-Replayed', 'true');
          return of(lockResult.responseBody);
        }

        if (lockResult.action === 'conflict-payload') {
          throw new ConflictException({
            type: 'https://docs.nexhr.io/problems/idempotency-conflict',
            title: 'Idempotency-Key Conflict',
            detail:
              'The supplied Idempotency-Key was already used with a different request payload or actor.',
          });
        }

        if (lockResult.action === 'conflict-in-progress') {
          throw new ConflictException({
            type: 'https://docs.nexhr.io/problems/idempotency-in-progress',
            title: 'Idempotent Request In Progress',
            detail:
              'A request with the supplied Idempotency-Key is currently being processed.',
          });
        }

        return next.handle().pipe(
          mergeMap((responseBody) =>
            from(
              this.completeLock({
                tenantId,
                idempotencyKey: key,
                statusCode: response?.statusCode ?? 200,
                responseBody,
              }),
            ).pipe(mergeMap(() => of(responseBody))),
          ),
          catchError((err: unknown) =>
            from(this.releaseLock(tenantId, key)).pipe(
              mergeMap(() => throwError(() => err)),
            ),
          ),
        );
      }),
    );
  }

  private async acquireLockOrReadExisting(params: {
    tenantId: string;
    idempotencyKey: string;
    requestMethod: string;
    requestPath: string;
    requestHash: string;
  }): Promise<
    | { action: 'acquired' }
    | { action: 'conflict-payload' }
    | { action: 'conflict-in-progress' }
    | { action: 'replay'; statusCode: number; responseBody: unknown }
  > {
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);

    try {
      await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;
        await tx.idempotencyRecord.create({
          data: {
            tenantId: params.tenantId,
            idempotencyKey: params.idempotencyKey,
            requestMethod: params.requestMethod,
            requestPath: params.requestPath,
            requestHash: params.requestHash,
            statusCode: IN_PROGRESS_STATUS_CODE,
            responseBody: { status: 'IN_PROGRESS' },
            expiresAt,
          },
        });
      }, params.tenantId);
      return { action: 'acquired' };
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      const code = (err as { code?: string })?.code;
      if (code !== 'P2002') {
        this.logger.error(
          `Failed to acquire idempotency lock for key "${params.idempotencyKey}" (failing closed): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw new ServiceUnavailableException({
          type: 'https://docs.nexhr.io/problems/idempotency-store-unavailable',
          title: 'Idempotency Store Unavailable',
          detail:
            'Unable to persist idempotency state due to temporary database unavailability. Please retry shortly.',
        });
      }
    }

    // Lock row already exists — inspect atomically
    try {
      return await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;
        const existing = await tx.idempotencyRecord.findUnique({
          where: {
            tenantId_idempotencyKey: {
              tenantId: params.tenantId,
              idempotencyKey: params.idempotencyKey,
            },
          },
        });

        if (!existing || existing.expiresAt <= new Date()) {
          const reclaimed = await tx.idempotencyRecord.updateMany({
            where: {
              tenantId: params.tenantId,
              idempotencyKey: params.idempotencyKey,
              expiresAt: { lte: new Date() },
            },
            data: {
              requestMethod: params.requestMethod,
              requestPath: params.requestPath,
              requestHash: params.requestHash,
              statusCode: IN_PROGRESS_STATUS_CODE,
              responseBody: { status: 'IN_PROGRESS' },
              expiresAt,
            },
          });
          return reclaimed.count > 0
            ? { action: 'acquired' as const }
            : { action: 'conflict-in-progress' as const };
        }

        if (existing.requestHash !== params.requestHash) {
          return { action: 'conflict-payload' as const };
        }

        if (existing.statusCode === IN_PROGRESS_STATUS_CODE) {
          return { action: 'conflict-in-progress' as const };
        }

        return {
          action: 'replay' as const,
          statusCode: existing.statusCode,
          responseBody: existing.responseBody,
        };
      }, params.tenantId);
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.logger.error(
        `Failed to inspect existing idempotency key "${params.idempotencyKey}" (failing closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new ServiceUnavailableException({
        type: 'https://docs.nexhr.io/problems/idempotency-store-unavailable',
        title: 'Idempotency Store Unavailable',
        detail:
          'Unable to verify idempotency state due to temporary database unavailability. Please retry shortly.',
      });
    }
  }

  private async completeLock(params: {
    tenantId: string;
    idempotencyKey: string;
    statusCode: number;
    responseBody: unknown;
  }): Promise<void> {
    if (params.statusCode >= 500) {
      await this.releaseLock(params.tenantId, params.idempotencyKey);
      return;
    }

    let safeJsonBody: Prisma.InputJsonValue | typeof Prisma.JsonNull;

    if (params.responseBody === undefined) {
      safeJsonBody = Prisma.JsonNull;
    } else if (isBinaryResponse(params.responseBody)) {
      safeJsonBody = { status: 'BINARY_STREAM_COMPLETED' };
    } else {
      try {
        safeJsonBody = JSON.parse(
          JSON.stringify(params.responseBody),
        ) as Prisma.InputJsonValue;
      } catch {
        safeJsonBody = { status: 'NON_SERIALIZABLE_RESPONSE' };
      }
    }

    try {
      await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;
        await tx.idempotencyRecord.updateMany({
          where: {
            tenantId: params.tenantId,
            idempotencyKey: params.idempotencyKey,
          },
          data: {
            statusCode: params.statusCode,
            responseBody: safeJsonBody,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          },
        });
      }, params.tenantId);
    } catch (err) {
      this.logger.warn(
        `Failed to finalize idempotency record for key "${params.idempotencyKey}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async releaseLock(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<void> {
    try {
      await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;
        await tx.idempotencyRecord.deleteMany({
          where: {
            tenantId,
            idempotencyKey,
            statusCode: IN_PROGRESS_STATUS_CODE,
          },
        });
      }, tenantId);
    } catch (err) {
      this.logger.warn(
        `Failed to release idempotency lock for key "${idempotencyKey}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
