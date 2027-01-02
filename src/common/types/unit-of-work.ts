/**
 * Opaque Unit-of-Work handle for cross-module ACID transactions.
 *
 * 5-Layer SoC Guarantee:
 * - Layer 4 (`data-access/prisma/`) wraps Prisma `TransactionClient` via `createUnitOfWork()`
 *   and unwraps it via `unwrapUnitOfWork()` inside repository methods.
 * - Layer 3 (`services/`) and `src/core/approvals/` pass `UnitOfWork` opaquely without ever
 *   importing `@prisma/client`, `PrismaService`, or `TenantPrismaService`.
 */

export const UOW_TX_SYMBOL: unique symbol = Symbol.for(
  'nexhr.unitOfWork.tx',
) as unknown as typeof UOW_TX_SYMBOL;

export interface UnitOfWork {
  readonly tenantId: string;
  readonly [UOW_TX_SYMBOL]: unknown;
}

/**
 * Wraps a Layer 4 database transaction client into an immutable tenant-bound UnitOfWork.
 */
export function createUnitOfWork<T>(tenantId: string, tx: T): UnitOfWork {
  const normalizedTenantId = tenantId.trim();
  if (!normalizedTenantId) {
    throw new Error('createUnitOfWork requires a non-empty tenantId.');
  }
  if (tx === null || tx === undefined) {
    throw new Error('createUnitOfWork requires a non-null transaction handle.');
  }

  return Object.freeze({
    tenantId: normalizedTenantId,
    [UOW_TX_SYMBOL]: tx,
  });
}

/**
 * Runtime type guard verifying an object is a valid branded UnitOfWork.
 */
export function isUnitOfWork(value: unknown): value is UnitOfWork {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<UnitOfWork>;
  return (
    typeof candidate.tenantId === 'string' &&
    candidate.tenantId.trim().length > 0 &&
    UOW_TX_SYMBOL in candidate &&
    candidate[UOW_TX_SYMBOL] !== null &&
    candidate[UOW_TX_SYMBOL] !== undefined
  );
}

/**
 * Unwraps the underlying Layer 4 transaction client from a UnitOfWork.
 * Fails closed if the brand is invalid or if `expectedTenantId` does not match.
 */
export function unwrapUnitOfWork<T>(
  uow: UnitOfWork,
  expectedTenantId?: string,
): T {
  if (!isUnitOfWork(uow)) {
    throw new Error(
      'Invalid UnitOfWork handle passed to Layer 4 repository boundary.',
    );
  }
  if (
    expectedTenantId !== undefined &&
    uow.tenantId !== expectedTenantId.trim()
  ) {
    throw new Error(
      `Cross-tenant UnitOfWork violation: expected "${expectedTenantId.trim()}", received "${uow.tenantId}".`,
    );
  }
  return uow[UOW_TX_SYMBOL] as T;
}
