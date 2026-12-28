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

      if (status >= HttpStatus.INTERNAL_SERVER_ERROR && process.env.NODE_ENV === 'production') {
        detail = 'An unexpected error occurred.';
        errors = undefined;
      }
    } else if (isPrismaKnownError(exception)) {
      const mapped = mapPrismaError(exception.code);
      status = mapped.status;
      title = mapped.title;
      type = mapped.type;
      detail = mapped.detail;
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

interface PrismaKnownErrorLike {
  name?: string;
  code: string;
}

function isPrismaKnownError(err: unknown): err is PrismaKnownErrorLike {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const candidate = err as { name?: unknown; code?: unknown };
  return (
    typeof candidate.code === 'string' &&
    (candidate.name === 'PrismaClientKnownRequestError' ||
      /^P\d{4}$/.test(candidate.code))
  );
}

function mapPrismaError(code: string): {
  status: number;
  title: string;
  type: string;
  detail: string;
} {
  switch (code) {
    case 'P2002':
      return {
        status: HttpStatus.CONFLICT,
        title: 'Conflict',
        type: 'https://docs.nexhr.io/problems/conflict',
        detail: 'A record with the same unique value already exists.',
      };
    case 'P2003':
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Invalid Reference',
        type: 'https://docs.nexhr.io/problems/foreign-key-violation',
        detail: 'Referenced record does not exist or cannot be modified.',
      };
    case 'P2025':
      return {
        status: HttpStatus.NOT_FOUND,
        title: 'Not Found',
        type: 'https://docs.nexhr.io/problems/not-found',
        detail: 'The requested record was not found.',
      };
    default:
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        title: 'Internal Server Error',
        type: 'https://docs.nexhr.io/problems/internal-server-error',
        detail: 'An unexpected error occurred.',
      };
  }
}
