import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AUTH_RBAC_REPOSITORY,
  type BreakGlassLeaseRecord,
  type IAuthRbacRepository,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

export const MAX_BREAK_GLASS_TTL_MINUTES = 240; // 4 hours max TTL

export interface RequestBreakGlassLeaseInput {
  tenantId: string;
  requesterUserId: string;
  approverUserId?: string | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
}

@Injectable()
export class BreakGlassJitService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
  ) {}

  async listLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]> {
    return this.authRbacRepo.listBreakGlassLeases(tenantId);
  }

  async requestEmergencyLease(
    input: RequestBreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    if (input.approverUserId && input.requesterUserId === input.approverUserId) {
      throw new ForbiddenException(
        'Break-glass elevation requires dual-custody approval by a different administrator.',
      );
    }

    if (!input.reason || input.reason.trim().length < 10) {
      throw new BadRequestException(
        'Break-glass elevation requires a documented reason (minimum 10 characters).',
      );
    }

    if (
      !Number.isInteger(input.ttlMinutes) ||
      input.ttlMinutes <= 0 ||
      input.ttlMinutes > MAX_BREAK_GLASS_TTL_MINUTES
    ) {
      throw new BadRequestException(
        `Break-glass TTL must be between 1 and ${MAX_BREAK_GLASS_TTL_MINUTES} minutes.`,
      );
    }

    if (input.grantedScopes.length === 0) {
      throw new BadRequestException(
        'Break-glass elevation requires at least one explicit scope.',
      );
    }

    const expiresAt = new Date(Date.now() + input.ttlMinutes * 60_000);
    const status = input.approverUserId ? 'APPROVED' : 'PENDING_APPROVAL';
    return this.authRbacRepo.createBreakGlassLease({
      tenantId: input.tenantId,
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId ?? null,
      reason: input.reason.trim(),
      ttlMinutes: input.ttlMinutes,
      grantedScopes: input.grantedScopes,
      status,
      expiresAt,
    });
  }

  async approveEmergencyLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
  ): Promise<BreakGlassLeaseRecord> {
    const existing = await this.authRbacRepo.findBreakGlassLeaseById(
      tenantId,
      leaseId,
    );
    if (!existing) {
      throw new NotFoundException('Break-glass lease not found.');
    }

    if (existing.requesterUserId === approverUserId) {
      throw new ForbiddenException(
        'Break-glass elevation requires dual-custody approval by a different administrator.',
      );
    }

    return this.authRbacRepo.approveBreakGlassLease(
      tenantId,
      leaseId,
      approverUserId,
    );
  }
}
