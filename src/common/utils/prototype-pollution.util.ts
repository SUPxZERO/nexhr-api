import { BadRequestException } from '@nestjs/common';

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const DEFAULT_MAX_OBJECT_DEPTH = 32;

interface TraversalFrame {
  value: unknown;
  path: string;
  depth: number;
}

function isTraversableObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    Buffer.isBuffer(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    value instanceof Map ||
    value instanceof Set
  ) {
    return false;
  }
  return true;
}

export interface PrototypePollutionCheckResult {
  safe: boolean;
  reason?: 'PROTOTYPE_POLLUTION' | 'MAX_DEPTH_EXCEEDED';
  path?: string;
}

/**
 * Iteratively inspects own property keys of nested objects/arrays for
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`) and
 * excessive nesting depth. Safe for `Object.create(null)` and cyclic graphs.
 */
export function inspectPrototypePollution(
  value: unknown,
  maxDepth = DEFAULT_MAX_OBJECT_DEPTH,
): PrototypePollutionCheckResult {
  if (!isTraversableObject(value)) {
    return { safe: true };
  }

  const visited = new WeakSet<object>();
  const stack: TraversalFrame[] = [{ value, path: '', depth: 0 }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const current = frame.value;

    if (!isTraversableObject(current)) {
      continue;
    }

    if (visited.has(current)) {
      continue;
    }
    visited.add(current);

    if (frame.depth > maxDepth) {
      return {
        safe: false,
        reason: 'MAX_DEPTH_EXCEEDED',
        path: frame.path || 'root',
      };
    }

    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        const item = current[i];
        if (isTraversableObject(item)) {
          stack.push({
            value: item,
            path: frame.path ? `${frame.path}[${i}]` : `[${i}]`,
            depth: frame.depth + 1,
          });
        }
      }
      continue;
    }

    // Check own enumerable & non-enumerable string keys safely (works on null-prototype objects).
    const ownKeys = Object.getOwnPropertyNames(current);
    for (const key of ownKeys) {
      const nextPath = frame.path ? `${frame.path}.${key}` : key;
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        return {
          safe: false,
          reason: 'PROTOTYPE_POLLUTION',
          path: nextPath,
        };
      }
      const child = current[key];
      if (isTraversableObject(child)) {
        stack.push({
          value: child,
          path: nextPath,
          depth: frame.depth + 1,
        });
      }
    }
  }

  return { safe: true };
}

/**
 * Returns the first offending property path if a prototype-pollution key is
 * present, or `null` when clean.
 */
export function findPrototypePollutionKey(
  value: unknown,
  maxDepth = DEFAULT_MAX_OBJECT_DEPTH,
): string | null {
  const result = inspectPrototypePollution(value, maxDepth);
  if (result.safe) {
    return null;
  }
  return result.path ?? 'root';
}

/**
 * Throws RFC 9457 `400 Bad Request` if `value` contains own `__proto__`,
 * `constructor`, or `prototype` keys or exceeds `maxDepth`.
 */
export function assertNoPrototypePollution(
  value: unknown,
  label = 'payload',
  maxDepth = DEFAULT_MAX_OBJECT_DEPTH,
): void {
  const result = inspectPrototypePollution(value, maxDepth);
  if (result.safe) {
    return;
  }

  if (result.reason === 'MAX_DEPTH_EXCEEDED') {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-payload',
      title: 'Bad Request',
      detail: `Request ${label} exceeds maximum nesting depth of ${maxDepth}.`,
      errors: [
        {
          field: result.path ?? label,
          code: 'MAX_DEPTH_EXCEEDED',
          message: `Maximum object nesting depth (${maxDepth}) exceeded.`,
        },
      ],
    });
  }

  throw new BadRequestException({
    type: 'https://docs.nexhr.io/problems/invalid-payload',
    title: 'Bad Request',
    detail: `Request ${label} contains a forbidden property key.`,
    errors: [
      {
        field: result.path ?? label,
        code: 'PROTOTYPE_POLLUTION',
        message:
          'Forbidden property key (__proto__, constructor, or prototype) is not allowed.',
      },
    ],
  });
}

export interface PrototypeCheckRequestLike {
  body?: unknown;
  query?: unknown;
  params?: unknown;
}

/**
 * Framework-agnostic HTTP middleware rejecting prototype-pollution keys on
 * raw parsed `req.body`, `req.query`, and `req.params` before pipes run.
 */
export function rejectPrototypePollutionMiddleware(
  req: PrototypeCheckRequestLike,
  _res: unknown,
  next: (err?: unknown) => void,
): void {
  try {
    assertNoPrototypePollution(req.body, 'body');
    assertNoPrototypePollution(req.query, 'query');
    assertNoPrototypePollution(req.params, 'params');
    next();
  } catch (err) {
    next(err);
  }
}
