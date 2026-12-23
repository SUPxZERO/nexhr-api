import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';

export interface ProblemDetailsError {
  field?: string;
  code?: string;
  message: string;
}

export interface ProblemDetailsBody {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  errors?: ProblemDetailsError[];
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let title = 'Internal Server Error';
    let detail = 'An unexpected error occurred.';
    let type = 'https://docs.nexhr.io/problems/internal-server-error';
    let errors: ProblemDetailsError[] | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      title = HttpStatus[status]?.replace(/_/g, ' ') ?? 'HTTP Error';
      type = `https://docs.nexhr.io/problems/http-${status}`;

      if (typeof res === 'string') {
        detail = res;
      } else if (res && typeof res === 'object') {
        const obj = res as Record<string, unknown>;
        if (typeof obj.title === 'string') title = obj.title;
        if (typeof obj.type === 'string') type = obj.type;

        if (Array.isArray(obj.message)) {
          detail = 'Request validation failed.';
          errors = obj.message.map((msg) => ({ message: String(msg) }));
        } else if (typeof obj.message === 'string') {
          detail = obj.message;
        } else if (typeof obj.detail === 'string') {
          detail = obj.detail;
        }

        if (Array.isArray(obj.errors)) {
          errors = obj.errors.map((err) => {
            if (err && typeof err === 'object') {
              const e = err as Record<string, unknown>;
              return {
                field: typeof e.field === 'string' ? e.field : undefined,
                code: typeof e.code === 'string' ? e.code : undefined,
                message: String(e.message ?? 'Invalid value'),
              };
            }
            return { message: String(err) };
          });
        }
      }
    } else if (exception instanceof Error) {
      detail =
        process.env.NODE_ENV === 'production'
          ? 'An unexpected error occurred.'
          : exception.message;
    }

    const body: ProblemDetailsBody = {
      type,
      title,
      status,
      detail,
      instance: request?.originalUrl ?? request?.url ?? '/',
      ...(errors && errors.length > 0 ? { errors } : {}),
    };

    response
      .status(status)
      .type('application/problem+json')
      .json(body);
  }
}
