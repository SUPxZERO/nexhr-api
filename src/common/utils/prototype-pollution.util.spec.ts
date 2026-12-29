import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  assertNoPrototypePollution,
  findPrototypePollutionKey,
  rejectPrototypePollutionMiddleware,
} from './prototype-pollution.util';

describe('prototype-pollution.util', () => {
  it('detects top-level, nested, array-nested, and null-prototype forbidden keys', () => {
    const protoPayload = JSON.parse('{"__proto__":{"isAdmin":true}}') as unknown;
    expect(findPrototypePollutionKey(protoPayload)).toBe('__proto__');
    expect(() => assertNoPrototypePollution(protoPayload)).toThrow(
      BadRequestException,
    );

    const nestedCtor = JSON.parse(
      '{"items":[{"meta":{"constructor":{"prototype":{"polluted":true}}}}]}',
    ) as unknown;
    expect(findPrototypePollutionKey(nestedCtor)).toBe(
      'items[0].meta.constructor',
    );
    expect(() => assertNoPrototypePollution(nestedCtor)).toThrow(
      BadRequestException,
    );

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.prototype = { evil: true };
    expect(findPrototypePollutionKey(nullProto)).toBe('prototype');
  });

  it('allows benign objects, Buffers, Dates, cyclic objects, and string values containing key names', () => {
    expect(
      findPrototypePollutionKey({
        sortBy: '__proto__',
        notes: 'constructor prototype',
        createdAt: new Date(),
        raw: Buffer.from('ok'),
      }),
    ).toBeNull();

    const cyclic: Record<string, unknown> = { name: 'safe' };
    cyclic.self = cyclic;
    expect(findPrototypePollutionKey(cyclic)).toBeNull();
  });

  it('rejects excessively deep nesting to prevent stack exhaustion', () => {
    let deep: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 40; i += 1) {
      deep = { child: deep };
    }
    expect(() => assertNoPrototypePollution(deep, 'body', 32)).toThrow(
      BadRequestException,
    );
  });

  it('rejectPrototypePollutionMiddleware forwards BadRequestException on poisoned req.body or req.query', () => {
    const nextOk = vi.fn();
    rejectPrototypePollutionMiddleware(
      { body: { name: 'Sok' }, query: { q: 'test' }, params: { id: '1' } },
      {},
      nextOk,
    );
    expect(nextOk).toHaveBeenCalledWith();

    const nextErr = vi.fn();
    rejectPrototypePollutionMiddleware(
      { body: JSON.parse('{"__proto__":{"admin":true}}') },
      {},
      nextErr,
    );
    expect(nextErr).toHaveBeenCalledTimes(1);
    expect(nextErr.mock.calls[0][0]).toBeInstanceOf(BadRequestException);
  });
});
