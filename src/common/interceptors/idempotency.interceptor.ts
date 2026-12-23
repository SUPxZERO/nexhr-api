import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { from, mergeMap, Observable, of } from 'rxjs';
import {
  TENANT_ID_CLS_KEY,
  TenantPrismaService,
} from '../../core/prisma/tenant-prisma.service';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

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

function computeRequestHash(
  method: string,
  path: string,
  body: unknown,
): string {
  const payload = JSON.stringify(
    canonicalize({
      method: method.toUpperCase(),
      path,
      body: body ?? null,
    }),
  );
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * DI-managed PostgreSQL-backed Idempotency-Key interceptor for mutating HTTP requests.
 *
 * - Non-mutating requests or requests without `Idempotency-Key` pass through untouched.
 * - Scopes replay records by `(tenantId, idempotencyKey)` inside RLS transactions.
 * - Replays stored response if SHA-256 request payload hash matches.
 * - Throws RFC 9457 `409 Conflict` if reused with a different request payload.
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
        user?: { tenantId?: string };
      }
    >();
    const response = http.getResponse<Response>();

    if (!request || !MUTATING_METHODS.has(request.method.toUpperCase())) {
      return next.handle();
    }

    const key = request.header('idempotency-key')?.trim();
    if (!key) {
      return next.handle();
    }

    if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-idempotency-key',
        title: 'Invalid Idempotency-Key',
        detail: `Idempotency-Key must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
      });
    }

    response?.setHeader('Idempotency-Key', key);
    request.idempotencyKey = key;

    const tenantId =
      this.cls.get<string>(TENANT_ID_CLS_KEY) ?? request.user?.tenantId;
    if (!tenantId) {
      // Unauthenticated/public mutating routes (e.g. login) pass through without DB record
      return next.handle();
    }

    const requestPath = (request.originalUrl ?? request.url ?? '/').slice(0, 255);
    const requestMethod = request.method.toUpperCase();
    const requestHash = computeRequestHash(
      requestMethod,
      requestPath,
      request.body,
    );

    return from(
      this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;
        return tx.idempotencyRecord.findUnique({
          where: {
            tenantId_idempotencyKey: {
              tenantId,
              idempotencyKey: key,
            },
          },
        });
      }, tenantId),
    ).pipe(
      mergeMap((existing) => {
        const now = new Date();
        if (existing && existing.expiresAt > now) {
          if (existing.requestHash !== requestHash) {
            throw new ConflictException({
              type: 'https://docs.nexhr.io/problems/idempotency-conflict',
              title: 'Idempotency-Key Conflict',
              detail:
                'The supplied Idempotency-Key was already used with a different request payload.',
            });
          }

          response?.status(existing.statusCode);
          response?.setHeader('Idempotency-Replayed', 'true');
          return of(existing.responseBody);
        }

        return next.handle().pipe(
          mergeMap((responseBody) =>
            from(
              this.persistRecord({
                tenantId,
                idempotencyKey: key,
                requestMethod,
                requestPath,
                requestHash,
                statusCode: response?.statusCode ?? 200,
                responseBody,
                expiredExists: Boolean(existing),
              }),
            ).pipe(mergeMap(() => of(responseBody))),
          ),
        );
      }),
    );
  }

  private async persistRecord(params: {
    tenantId: string;
    idempotencyKey: string;
    requestMethod: string;
    requestPath: string;
    requestHash: string;
    statusCode: number;
    responseBody: unknown;
    expiredExists: boolean;
  }): Promise<void> {
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
    const safeJsonBody =
      params.responseBody === undefined
        ? Prisma.JsonNull
        : (JSON.parse(JSON.stringify(params.responseBody)) as Prisma.InputJsonValue);

    try {
      await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;
        if (params.expiredExists) {
          await tx.idempotencyRecord.update({
            where: {
              tenantId_idempotencyKey: {
                tenantId: params.tenantId,
                idempotencyKey: params.idempotencyKey,
              },
            },
            data: {
              requestMethod: params.requestMethod,
              requestPath: params.requestPath,
              requestHash: params.requestHash,
              statusCode: params.statusCode,
              responseBody: safeJsonBody,
              expiresAt,
            },
          });
        } else {
          await tx.idempotencyRecord.create({
            data: {
              tenantId: params.tenantId,
              idempotencyKey: params.idempotencyKey,
              requestMethod: params.requestMethod,
              requestPath: params.requestPath,
              requestHash: params.requestHash,
              statusCode: params.statusCode,
              responseBody: safeJsonBody,
              expiresAt,
            },
          });
        }
      }, params.tenantId);
    } catch (err) {
      // Ignore unique race if a concurrent identical request stored it first
      const code = (err as { code?: string })?.code;
      if (code === 'P2002') {
        return;
      }
      this.logger.warn(
        `Failed to persist idempotency record for key "${params.idempotencyKey}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
