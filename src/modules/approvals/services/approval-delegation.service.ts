import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  APPROVALS_REPOSITORY,
  type ApprovalDelegationEntity,
  type ApprovalScopeTier,
  type IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import { isNonDelegableAction } from './approver-fallback-resolver.service';

const MAX_DELEGATION_DAYS = 90;
const MS_PER_DAY = 86_400_000;

export interface CreateApprovalDelegationInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly fromUserId?: string;
  readonly toUserId: string;
  readonly actionKeys?: readonly string[];
  readonly validFrom: Date;
  readonly validTo: Date;
  readonly scopeTier: ApprovalScopeTier;
}

@Injectable()
export class ApprovalDelegationService {
  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
  ) {}

  listDelegations(
    tenantId: string,
    actorUserId: string,
    scopeTier: ApprovalScopeTier,
    activeOnly = false,
  ): Promise<ApprovalDelegationEntity[]> {
    const isTenantAdmin = scopeTier === 'TENANT';
    return this.repository.listDelegations(tenantId, {
      ...(isTenantAdmin ? {} : { userId: actorUserId }),
      activeOnly,
    });
  }

  async createDelegation(
    input: CreateApprovalDelegationInput,
  ): Promise<ApprovalDelegationEntity> {
    const isTenantAdmin = input.scopeTier === 'TENANT';
    const resolvedFromUserId = input.fromUserId?.trim() || input.actorUserId;

    if (
      !isTenantAdmin &&
      resolvedFromUserId.toLowerCase() !== input.actorUserId.toLowerCase()
    ) {
      throw new ForbiddenException(
        'Non-admin users may only create out-of-office delegations for themselves.',
      );
    }

    if (resolvedFromUserId.toLowerCase() === input.toUserId.trim().toLowerCase()) {
      throw new BadRequestException(
        'DELEGATION_SELF_FORBIDDEN: Cannot delegate approval authority to yourself.',
      );
    }

    const fromMs = input.validFrom.getTime();
    const toMs = input.validTo.getTime();
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
      throw new BadRequestException(
        'DELEGATION_INVALID_WINDOW: validTo must be strictly after validFrom.',
      );
    }

    if (toMs - fromMs > MAX_DELEGATION_DAYS * MS_PER_DAY) {
      throw new BadRequestException(
        `DELEGATION_MAX_WINDOW_EXCEEDED: Delegation window cannot exceed ${MAX_DELEGATION_DAYS} days.`,
      );
    }

    const cleanedKeys = (input.actionKeys ?? ['*'])
      .map((k) => k.trim())
      .filter((k) => k.length > 0);
    const effectiveKeys = cleanedKeys.length > 0 ? cleanedKeys : ['*'];

    for (const key of effectiveKeys) {
      if (key !== '*' && isNonDelegableAction(key)) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/non-delegable-floor',
          title: 'Non-Delegable Security Floor',
          code: 'NON_DELEGABLE_ACTION_FLOOR',
          message: `Action "${key}" is a non-delegable security/statutory floor and cannot be delegated.`,
        });
      }
    }

    return this.repository.createDelegation({
      tenantId: input.tenantId,
      fromUserId: resolvedFromUserId,
      toUserId: input.toUserId.trim(),
      actionKeys: effectiveKeys,
      validFrom: input.validFrom,
      validTo: input.validTo,
      actorUserId: input.actorUserId,
    });
  }

  revokeDelegation(
    tenantId: string,
    delegationId: string,
    actorUserId: string,
    scopeTier: ApprovalScopeTier,
  ): Promise<ApprovalDelegationEntity> {
    return this.repository.revokeDelegation(
      tenantId,
      delegationId,
      actorUserId,
      scopeTier === 'TENANT',
    );
  }
}
