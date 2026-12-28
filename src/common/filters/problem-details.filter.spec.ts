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
});
