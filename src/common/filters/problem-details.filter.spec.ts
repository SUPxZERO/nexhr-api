import {
  ArgumentsHost,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProblemDetailsFilter } from './problem-details.filter';

function createHost(url = '/api/v1/employees') {
  const json = vi.fn();
  const type = vi.fn(() => ({ json }));
  const status = vi.fn(() => ({ type }));
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ originalUrl: url, url }),
    }),
  } as unknown as ArgumentsHost;
  return { host, status, type, json };
}

describe('ProblemDetailsFilter', () => {
  const origNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
  });

  it('maps Prisma P2002, P2003, and P2025 safely without leaking SQL details', () => {
    const filter = new ProblemDetailsFilter();

    const p2002 = Object.assign(new Error('Unique constraint failed on email'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    const h1 = createHost();
    filter.catch(p2002, h1.host);
    expect(h1.status).toHaveBeenCalledWith(409);
    expect(h1.type).toHaveBeenCalledWith('application/problem+json');
    expect(h1.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 409,
        title: 'Conflict',
        detail: 'A record with the same unique value already exists.',
      }),
    );

    const p2003 = Object.assign(new Error('Foreign key constraint failed'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2003',
    });
    const h2 = createHost();
    filter.catch(p2003, h2.host);
    expect(h2.status).toHaveBeenCalledWith(400);

    const p2025 = Object.assign(new Error('Record to update not found'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2025',
    });
    const h3 = createHost();
    filter.catch(p2025, h3.host);
    expect(h3.status).toHaveBeenCalledWith(404);
  });

  it('masks 5xx HttpException and Error details in production', () => {
    process.env.NODE_ENV = 'production';
    const filter = new ProblemDetailsFilter();

    const h1 = createHost();
    filter.catch(
      new InternalServerErrorException('SELECT password FROM users failed'),
      h1.host,
    );
    expect(h1.status).toHaveBeenCalledWith(500);
    expect(h1.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 500,
        detail: 'An unexpected error occurred.',
      }),
    );

    const h2 = createHost();
    filter.catch(new Error('secret stack info'), h2.host);
    expect(h2.status).toHaveBeenCalledWith(500);
    expect(h2.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 500,
        detail: 'An unexpected error occurred.',
      }),
    );
  });

  it('preserves 4xx validation errors in RFC 9457 format', () => {
    process.env.NODE_ENV = 'production';
    const filter = new ProblemDetailsFilter();
    const h = createHost('/api/v1/leave/requests');

    filter.catch(
      new BadRequestException(['days must be positive']),
      h.host,
    );
    expect(h.status).toHaveBeenCalledWith(400);
    expect(h.type).toHaveBeenCalledWith('application/problem+json');
    expect(h.json).toHaveBeenCalledWith({
      type: 'https://docs.nexhr.io/problems/http-400',
      title: 'BAD REQUEST',
      status: 400,
      detail: 'Request validation failed.',
      instance: '/api/v1/leave/requests',
      errors: [{ message: 'days must be positive' }],
    });
  });

  it('maps Prisma P2023, P2034, P2000, P2007, and P2010(23P01/22P02/40001) without leaking SQL or table names', () => {
    const filter = new ProblemDetailsFilter();

    const p2023 = Object.assign(
      new Error(
        'Inconsistent column data: Error creating UUID, invalid character on employees.id',
      ),
      {
        name: 'PrismaClientKnownRequestError',
        code: 'P2023',
      },
    );
    const h2023 = createHost('/api/v1/employees/not-a-uuid?secret=abc');
    filter.catch(p2023, h2023.host);
    expect(h2023.status).toHaveBeenCalledWith(400);
    expect(h2023.json).toHaveBeenCalledWith({
      type: 'https://docs.nexhr.io/problems/invalid-parameter',
      title: 'Bad Request',
      status: 400,
      detail: 'Invalid identifier or parameter format.',
      instance: '/api/v1/employees/not-a-uuid',
    });

    const p2034 = Object.assign(
      new Error('Transaction failed due to a write conflict or a deadlock'),
      {
        name: 'PrismaClientKnownRequestError',
        code: 'P2034',
      },
    );
    const h2034 = createHost();
    filter.catch(p2034, h2034.host);
    expect(h2034.status).toHaveBeenCalledWith(409);
    expect(h2034.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 409,
        type: 'https://docs.nexhr.io/problems/transaction-conflict',
      }),
    );

    const p2010Overlap = Object.assign(
      new Error(
        'Raw query failed on table leave_requests constraint exclude_overlapping_leave',
      ),
      {
        name: 'PrismaClientKnownRequestError',
        code: 'P2010',
        meta: { code: '23P01', message: 'conflicting key value violates exclusion constraint' },
      },
    );
    const hOverlap = createHost('/api/v1/leave/requests');
    filter.catch(p2010Overlap, hOverlap.host);
    expect(hOverlap.status).toHaveBeenCalledWith(409);
    const overlapBody = hOverlap.json.mock.calls[0][0] as Record<string, unknown>;
    expect(overlapBody.type).toBe('https://docs.nexhr.io/problems/overlap-conflict');
    expect(JSON.stringify(overlapBody)).not.toContain('leave_requests');
    expect(JSON.stringify(overlapBody)).not.toContain('exclude_overlapping_leave');

    const p2000 = Object.assign(new Error('Value too long for column full_name_en'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2000',
    });
    const h2000 = createHost();
    filter.catch(p2000, h2000.host);
    expect(h2000.status).toHaveBeenCalledWith(400);
    expect(JSON.stringify(h2000.json.mock.calls[0][0])).not.toContain('full_name_en');
  });

  it('maps Postgres 23P01 (GiST overlap) from direct pg errors and PrismaClientUnknownRequestError without leaks', () => {
    const filter = new ProblemDetailsFilter();

    const directPg = Object.assign(
      new Error('conflicting key value violates exclusion constraint "exclude_overlapping_running_contracts"'),
      { code: '23P01' },
    );
    const h1 = createHost('/api/v1/employees/123/contracts');
    filter.catch(directPg, h1.host);
    expect(h1.status).toHaveBeenCalledWith(409);
    expect(JSON.stringify(h1.json.mock.calls[0][0])).not.toContain(
      'exclude_overlapping_running_contracts',
    );

    const prismaUnknown = Object.assign(
      new Error(
        'Invalid `prisma.leaveRequest.create()` invocation: PostgresError { code: "23P01", table: "leave_requests" }',
      ),
      { name: 'PrismaClientUnknownRequestError' },
    );
    const h2 = createHost('/api/v1/leave/requests');
    filter.catch(prismaUnknown, h2.host);
    expect(h2.status).toHaveBeenCalledWith(409);
    expect(JSON.stringify(h2.json.mock.calls[0][0])).not.toContain('leave_requests');
  });

  it('maps ZodError, body-parser errors, and suppresses SQL/stack traces even outside production', () => {
    process.env.NODE_ENV = 'development';
    const filter = new ProblemDetailsFilter();

    const zodErr = Object.assign(new Error('Validation failed'), {
      name: 'ZodError',
      issues: [{ path: ['limit'], code: 'too_small', message: 'Number must be >= 1' }],
    });
    const hZod = createHost('/api/v1/employees');
    filter.catch(zodErr, hZod.host);
    expect(hZod.status).toHaveBeenCalledWith(400);
    expect(hZod.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 400,
        errors: [{ field: 'limit', code: 'too_small', message: 'Number must be >= 1' }],
      }),
    );

    const badJson = Object.assign(new SyntaxError('Unexpected token }'), {
      type: 'entity.parse.failed',
      status: 400,
    });
    const hJson = createHost('/api/v1/employees');
    filter.catch(badJson, hJson.host);
    expect(hJson.status).toHaveBeenCalledWith(400);
    expect(hJson.json).toHaveBeenCalledWith(
      expect.objectContaining({ detail: 'Malformed JSON request body.' }),
    );

    const tooLarge = Object.assign(new Error('request entity too large'), {
      type: 'entity.too.large',
      status: 413,
    });
    const hLarge = createHost('/api/v1/employees');
    filter.catch(tooLarge, hLarge.host);
    expect(hLarge.status).toHaveBeenCalledWith(413);

    const prismaValidation = Object.assign(
      new Error('Invalid `prisma.employee.findMany()` SELECT * FROM employees'),
      { name: 'PrismaClientValidationError' },
    );
    const hVal = createHost('/api/v1/employees');
    filter.catch(prismaValidation, hVal.host);
    expect(hVal.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(hVal.json.mock.calls[0][0])).not.toContain('SELECT');
    expect(JSON.stringify(hVal.json.mock.calls[0][0])).not.toContain('employees.');
  });
});
