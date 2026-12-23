import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Sprint-1 Idempotency-Key hook for mutating HTTP requests.
 * Echoes the client-supplied Idempotency-Key header and stores it on request
 * locals so downstream services/middleware can persist replay records in Redis.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    if (request && MUTATING_METHODS.has(request.method.toUpperCase())) {
      const key = request.header('idempotency-key')?.trim();
      if (key) {
        response?.setHeader('Idempotency-Key', key);
        (request as Request & { idempotencyKey?: string }).idempotencyKey = key;
      }
    }

    return next.handle();
  }
}
