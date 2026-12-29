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

      if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
        title = 'Internal Server Error';
        type = 'https://docs.nexhr.io/problems/internal-server-error';
        detail = 'An unexpected error occurred.';
        errors = undefined;
      }
    } else if (isZodError(exception)) {
      status = HttpStatus.BAD_REQUEST;
      title = 'Bad Request';
      type = 'https://docs.nexhr.io/problems/validation-error';
      detail = 'Request validation failed.';
      errors = exception.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.map(String).join('.') : undefined,
        code: typeof issue.code === 'string' ? issue.code : undefined,
        message: String(issue.message ?? 'Invalid value'),
      }));
    } else if (isBodyParserError(exception)) {
      const mapped = mapBodyParserError(exception);
      status = mapped.status;
      title = mapped.title;
      type = mapped.type;
      detail = mapped.detail;
    } else if (isPrismaKnownError(exception)) {
      const mapped = mapPrismaError(exception);
      status = mapped.status;
      title = mapped.title;
      type = mapped.type;
      detail = mapped.detail;
    } else {
      const pgCode = extractPostgresSqlState(exception);
      if (pgCode) {
        const mapped = mapPostgresSqlState(pgCode);
        status = mapped.status;
        title = mapped.title;
        type = mapped.type;
        detail = mapped.detail;
      }
      // All other Prisma/database/unexpected errors intentionally keep the generic
      // 500 RFC 9457 body so raw SQL, table/constraint names, and stack traces never leak.
    }

    const body: ProblemDetailsBody = {
      type,
      title,
      status,
      detail,
      instance: sanitizeInstancePath(request?.originalUrl ?? request?.url ?? '/'),
      ...(errors && errors.length > 0 ? { errors } : {}),
    };

    response
      .status(status)
      .type('application/problem+json')
      .json(body);
  }
}

interface MappedProblem {
  status: number;
  title: string;
  type: string;
  detail: string;
}

const GENERIC_INTERNAL_PROBLEM: MappedProblem = {
  status: HttpStatus.INTERNAL_SERVER_ERROR,
  title: 'Internal Server Error',
  type: 'https://docs.nexhr.io/problems/internal-server-error',
  detail: 'An unexpected error occurred.',
};

interface PrismaKnownErrorLike {
  name?: string;
  code: string;
  meta?: Record<string, unknown>;
  cause?: unknown;
  message?: string;
}

interface ZodIssueLike {
  path: Array<string | number>;
  code?: unknown;
  message?: unknown;
}

interface ZodErrorLike {
  name: string;
  issues: ZodIssueLike[];
}

interface BodyParserErrorLike {
  type?: string;
  status?: number;
  statusCode?: number;
}

const KNOWN_PG_SQLSTATE_REGEX =
  /\b(?:code:\s*["']?|SQLSTATE\s*\[?)(23P01|23505|23503|22P02|40001|40P01)\b/i;

function sanitizeInstancePath(rawUrl: string): string {
  const withoutQuery = (rawUrl || '/').split('?')[0] ?? '/';
  let cleaned = '';
  for (let i = 0; i < withoutQuery.length; i += 1) {
    const code = withoutQuery.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      cleaned += withoutQuery[i];
    }
  }
  return cleaned || '/';
}

function isZodError(err: unknown): err is ZodErrorLike {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const candidate = err as { name?: unknown; issues?: unknown };
  return candidate.name === 'ZodError' && Array.isArray(candidate.issues);
}

function isBodyParserError(err: unknown): err is BodyParserErrorLike {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const candidate = err as BodyParserErrorLike;
  return (
    candidate.type === 'entity.parse.failed' ||
    candidate.type === 'entity.too.large'
  );
}

function mapBodyParserError(err: BodyParserErrorLike): MappedProblem {
  if (err.type === 'entity.too.large') {
    return {
      status: HttpStatus.PAYLOAD_TOO_LARGE,
      title: 'Payload Too Large',
      type: 'https://docs.nexhr.io/problems/payload-too-large',
      detail: 'Request payload exceeds the maximum allowed size.',
    };
  }
  return {
    status: HttpStatus.BAD_REQUEST,
    title: 'Bad Request',
    type: 'https://docs.nexhr.io/problems/malformed-json',
    detail: 'Malformed JSON request body.',
  };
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

function isPostgresSqlState(code: unknown): code is string {
  return typeof code === 'string' && /^[0-9A-Z]{5}$/i.test(code.trim());
}

function extractPostgresSqlState(err: unknown): string | null {
  if (!err || typeof err !== 'object') {
    return null;
  }
  const record = err as Record<string, unknown>;

  if (isPostgresSqlState(record.code) && !/^P\d{4}$/i.test(record.code)) {
    return record.code.trim().toUpperCase();
  }

  const meta =
    record.meta && typeof record.meta === 'object'
      ? (record.meta as Record<string, unknown>)
      : null;
  if (meta) {
    if (isPostgresSqlState(meta.code)) {
      return meta.code.trim().toUpperCase();
    }
    const driverErr =
      meta.driverAdapterError && typeof meta.driverAdapterError === 'object'
        ? (meta.driverAdapterError as Record<string, unknown>)
        : null;
    const driverCause =
      driverErr?.cause && typeof driverErr.cause === 'object'
        ? (driverErr.cause as Record<string, unknown>)
        : null;
    if (isPostgresSqlState(driverCause?.originalCode)) {
      return driverCause.originalCode.trim().toUpperCase();
    }
  }

  if (record.cause && typeof record.cause === 'object') {
    const causeCode = extractPostgresSqlState(record.cause);
    if (causeCode) {
      return causeCode;
    }
  }

  if (typeof record.message === 'string') {
    const match = KNOWN_PG_SQLSTATE_REGEX.exec(record.message);
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
  }

  return null;
}

function mapPostgresSqlState(sqlState: string): MappedProblem {
  switch (sqlState.toUpperCase()) {
    case '23P01':
      return {
        status: HttpStatus.CONFLICT,
        title: 'Conflict',
        type: 'https://docs.nexhr.io/problems/overlap-conflict',
        detail:
          'The requested range or schedule overlaps with an existing record.',
      };
    case '23505':
      return {
        status: HttpStatus.CONFLICT,
        title: 'Conflict',
        type: 'https://docs.nexhr.io/problems/conflict',
        detail: 'A record with the same unique value already exists.',
      };
    case '23503':
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Invalid Reference',
        type: 'https://docs.nexhr.io/problems/foreign-key-violation',
        detail: 'Referenced record does not exist or cannot be modified.',
      };
    case '22P02':
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Bad Request',
        type: 'https://docs.nexhr.io/problems/invalid-parameter',
        detail: 'Invalid identifier or parameter format.',
      };
    case '40001':
    case '40P01':
      return {
        status: HttpStatus.CONFLICT,
        title: 'Conflict',
        type: 'https://docs.nexhr.io/problems/transaction-conflict',
        detail:
          'The operation conflicted with a concurrent update. Please retry.',
      };
    default:
      return GENERIC_INTERNAL_PROBLEM;
  }
}

function mapPrismaError(err: PrismaKnownErrorLike): MappedProblem {
  switch (err.code) {
    case 'P2000':
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Bad Request',
        type: 'https://docs.nexhr.io/problems/value-too-long',
        detail: 'Input value exceeds the maximum allowed length.',
      };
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
    case 'P2007':
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Bad Request',
        type: 'https://docs.nexhr.io/problems/invalid-parameter',
        detail: 'Invalid input data format.',
      };
    case 'P2010': {
      const sqlState = extractPostgresSqlState(err);
      return sqlState ? mapPostgresSqlState(sqlState) : GENERIC_INTERNAL_PROBLEM;
    }
    case 'P2023':
      return {
        status: HttpStatus.BAD_REQUEST,
        title: 'Bad Request',
        type: 'https://docs.nexhr.io/problems/invalid-parameter',
        detail: 'Invalid identifier or parameter format.',
      };
    case 'P2025':
      return {
        status: HttpStatus.NOT_FOUND,
        title: 'Not Found',
        type: 'https://docs.nexhr.io/problems/not-found',
        detail: 'The requested record was not found.',
      };
    case 'P2034':
      return {
        status: HttpStatus.CONFLICT,
        title: 'Conflict',
        type: 'https://docs.nexhr.io/problems/transaction-conflict',
        detail:
          'The operation conflicted with a concurrent update. Please retry.',
      };
    default:
      return GENERIC_INTERNAL_PROBLEM;
  }
}
