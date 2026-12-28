import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ALL_PERMISSION_TARGETS } from '../../../../common/constants/permissions.catalog';
import {
  AUTH_RBAC_REPOSITORY,
  type BreakGlassLeaseRecord,
  type IAuthRbacRepository,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

export const MAX_BREAK_GLASS_TTL_MINUTES = 240; // 4 hours max TTL

const CANONICAL_NON_WILDCARD_PERMISSIONS: ReadonlySet<string> = new Set(
  ALL_PERMISSION_TARGETS.filter((p) => !p.includes('*')),
);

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
    if (!input.tenantId?.trim() || !input.requesterUserId?.trim()) {
      throw new ForbiddenException(
        'Break-glass elevation requires valid tenant and requester context.',
      );
    }

    if (
      input.approverUserId &&
      input.requesterUserId.trim() === input.approverUserId.trim()
    ) {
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

    const normalizedScopes = Array.from(
      new Set(input.grantedScopes.map((s) => s.trim()).filter(Boolean)),
    );
    if (normalizedScopes.length === 0) {
      throw new BadRequestException(
        'Break-glass elevation requires at least one explicit scope.',
      );
    }

    if (normalizedScopes.some((scope) => scope.includes('*'))) {
      throw new BadRequestException(
        'Break-glass elevation forbids wildcard (*) scopes; specify explicit permission targets (ADM-15).',
      );
    }

    for (const scope of normalizedScopes) {
      if (!CANONICAL_NON_WILDCARD_PERMISSIONS.has(scope)) {
        throw new BadRequestException(
          `Unknown break-glass scope '${scope}'. Scopes must be defined in the canonical permission catalog.`,
        );
      }
    }

    const expiresAt = new Date(Date.now() + input.ttlMinutes * 60_000);
    const status = input.approverUserId ? 'APPROVED' : 'PENDING_APPROVAL';
    return this.authRbacRepo.createBreakGlassLease({
      tenantId: input.tenantId,
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId ?? null,
      reason: input.reason.trim(),
      ttlMinutes: input.ttlMinutes,
      grantedScopes: normalizedScopes,
      status,
      expiresAt,
    });
  }

  async approveEmergencyLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
  ): Promise<BreakGlassLeaseRecord> {
    if (!tenantId?.trim() || !leaseId?.trim() || !approverUserId?.trim()) {
      throw new ForbiddenException(
        'Break-glass approval requires valid tenant, lease, and approver context.',
      );
    }

    const existing = await this.authRbacRepo.findBreakGlassLeaseById(
      tenantId,
      leaseId,
    );
    if (!existing || existing.tenantId !== tenantId) {
      throw new NotFoundException('Break-glass lease not found.');
    }

    if (existing.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(
        `Break-glass lease cannot be approved from status '${existing.status}'.`,
      );
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      throw new ConflictException(
        'Break-glass lease request has expired and cannot be approved.',
      );
    }

    if (existing.requesterUserId.trim() === approverUserId.trim()) {
      throw new ForbiddenException(
        'Break-glass elevation requires dual-custody approval by a different administrator.',
      );
    }

    if (
      !Number.isInteger(existing.ttlMinutes) ||
      existing.ttlMinutes <= 0 ||
      existing.ttlMinutes > MAX_BREAK_GLASS_TTL_MINUTES
    ) {
      throw new BadRequestException(
        `Break-glass TTL must be between 1 and ${MAX_BREAK_GLASS_TTL_MINUTES} minutes.`,
      );
    }

    // Mint fresh lease expiration window at approval time (`now + ttlMinutes`)
    const approvedExpiresAt = new Date(
      Date.now() + existing.ttlMinutes * 60_000,
    );

    return this.authRbacRepo.approveBreakGlassLease(
      tenantId,
      leaseId,
      approverUserId,
      approvedExpiresAt,
    );
  }

  async revokeEmergencyLease(
    tenantId: string,
    leaseId: string,
    actorUserId: string,
    reason?: string,
  ): Promise<BreakGlassLeaseRecord> {
    if (!tenantId?.trim() || !leaseId?.trim() || !actorUserId?.trim()) {
      throw new ForbiddenException(
        'Break-glass revocation requires valid tenant, lease, and actor context.',
      );
    }

    const existing = await this.authRbacRepo.findBreakGlassLeaseById(
      tenantId,
      leaseId,
    );
    if (!existing || existing.tenantId !== tenantId) {
      throw new NotFoundException('Break-glass lease not found.');
    }

    if (existing.status === 'REVOKED') {
      throw new ConflictException('Break-glass lease is already revoked.');
    }

    if (!this.authRbacRepo.revokeBreakGlassLease) {
      throw new BadRequestException(
        'Break-glass lease revocation is not supported by the active repository.',
      );
    }

    return this.authRbacRepo.revokeBreakGlassLease(
      tenantId,
      leaseId,
      actorUserId,
      reason?.trim() || 'Manual early revocation',
    );
  }
}
