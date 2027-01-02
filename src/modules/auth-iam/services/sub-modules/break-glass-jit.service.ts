import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ALL_PERMISSION_TARGETS } from '../../../../common/constants/permissions.catalog';
import {
  AUTH_RBAC_REPOSITORY,
  type BreakGlassLeaseRecord,
  type IAuthRbacRepository,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from './dynamic-rbac-engine.service';

export const MAX_BREAK_GLASS_TTL_MINUTES = 240; // 4 hours max TTL
export const MAX_BREAK_GLASS_SCOPES = 32;
const MIN_BREAK_GLASS_REASON_LENGTH = 10;
const MAX_BREAK_GLASS_REASON_LENGTH = 500;
const MIN_REVOKE_REASON_LENGTH = 3;
const MAX_REVOKE_REASON_LENGTH = 500;

const CANONICAL_NON_WILDCARD_PERMISSIONS: ReadonlySet<string> = new Set(
  ALL_PERMISSION_TARGETS.filter((p) => !p.includes('*')),
);

function isSameUserId(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isValidUnexpiredDate(value: unknown, nowMs = Date.now()): boolean {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime()) &&
    value.getTime() > nowMs
  );
}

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
    @Optional()
    private readonly dynamicRbac?: DynamicRbacEngineService,
  ) {}

  async listLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]> {
    return this.authRbacRepo.listBreakGlassLeases(tenantId);
  }

  private normalizeAndValidateScopes(grantedScopes: unknown): string[] {
    if (!Array.isArray(grantedScopes)) {
      throw new BadRequestException(
        'Break-glass elevation requires an explicit array of scopes.',
      );
    }

    const normalizedScopes = Array.from(
      new Set(
        grantedScopes
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
    if (normalizedScopes.length === 0) {
      throw new BadRequestException(
        'Break-glass elevation requires at least one explicit scope.',
      );
    }

    if (normalizedScopes.length > MAX_BREAK_GLASS_SCOPES) {
      throw new BadRequestException(
        `Break-glass elevation supports at most ${MAX_BREAK_GLASS_SCOPES} explicit scopes.`,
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

    return normalizedScopes;
  }

  async requestEmergencyLease(
    input: RequestBreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    const normalizedTenantId = input.tenantId?.trim() ?? '';
    const normalizedRequesterId = input.requesterUserId?.trim() ?? '';
    if (!normalizedTenantId || !normalizedRequesterId) {
      throw new ForbiddenException(
        'Break-glass elevation requires valid tenant and requester context.',
      );
    }

    // Reject whitespace-only approverUserId from silently auto-approving a lease.
    const normalizedApproverId = input.approverUserId?.trim() || null;

    if (
      normalizedApproverId &&
      isSameUserId(normalizedRequesterId, normalizedApproverId)
    ) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: normalizedTenantId,
        actorUserId: normalizedRequesterId,
        action: 'EMERGENCY_JIT_SOD_VIOLATION',
        entityType: 'BREAK_GLASS_LEASE',
        entityId: null,
        summaryEn:
          'Blocked self-approved break-glass elevation request (Four-Eyes SoD violation).',
        details: {
          requesterUserId: normalizedRequesterId,
          approverUserId: normalizedApproverId,
        },
      });
      throw new ForbiddenException(
        'Break-glass elevation requires dual-custody approval by a different administrator.',
      );
    }

    const trimmedReason =
      typeof input.reason === 'string' ? input.reason.trim() : '';
    if (
      trimmedReason.length < MIN_BREAK_GLASS_REASON_LENGTH ||
      trimmedReason.length > MAX_BREAK_GLASS_REASON_LENGTH
    ) {
      throw new BadRequestException(
        `Break-glass elevation requires a documented reason (${MIN_BREAK_GLASS_REASON_LENGTH}-${MAX_BREAK_GLASS_REASON_LENGTH} characters).`,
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

    const normalizedScopes = this.normalizeAndValidateScopes(
      input.grantedScopes,
    );

    const expiresAt = new Date(Date.now() + input.ttlMinutes * 60_000);
    const status = normalizedApproverId ? 'APPROVED' : 'PENDING_APPROVAL';
    return this.authRbacRepo.createBreakGlassLease({
      tenantId: normalizedTenantId,
      requesterUserId: normalizedRequesterId,
      approverUserId: normalizedApproverId,
      reason: trimmedReason,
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
    const normalizedTenantId = tenantId?.trim() ?? '';
    const normalizedLeaseId = leaseId?.trim() ?? '';
    const normalizedApproverId = approverUserId?.trim() ?? '';
    if (!normalizedTenantId || !normalizedLeaseId || !normalizedApproverId) {
      throw new ForbiddenException(
        'Break-glass approval requires valid tenant, lease, and approver context.',
      );
    }

    const existing = await this.authRbacRepo.findBreakGlassLeaseById(
      normalizedTenantId,
      normalizedLeaseId,
    );
    if (!existing || existing.tenantId !== normalizedTenantId) {
      throw new NotFoundException('Break-glass lease not found.');
    }

    if (existing.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(
        `Break-glass lease cannot be approved from status '${existing.status}'.`,
      );
    }

    if (!isValidUnexpiredDate(existing.expiresAt)) {
      throw new ConflictException(
        'Break-glass lease request has expired and cannot be approved.',
      );
    }

    if (isSameUserId(existing.requesterUserId, normalizedApproverId)) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: normalizedTenantId,
        actorUserId: normalizedApproverId,
        action: 'EMERGENCY_JIT_SOD_VIOLATION',
        entityType: 'BREAK_GLASS_LEASE',
        entityId: existing.leaseId,
        summaryEn:
          'Blocked self-approval of pending break-glass lease (Four-Eyes SoD violation).',
        details: {
          leaseId: existing.leaseId,
          requesterUserId: existing.requesterUserId,
          approverUserId: normalizedApproverId,
        },
      });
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

    // Defense-in-depth: re-validate stored scopes so legacy/corrupted wildcard rows can never be approved.
    const validatedScopes = this.normalizeAndValidateScopes(
      existing.grantedScopes,
    );

    // PRM-13 ceiling: approver can only approve scopes they themselves permanently hold (or be system OWNER).
    const rbacEngine =
      this.dynamicRbac ?? new DynamicRbacEngineService(this.authRbacRepo);
    await rbacEngine.assertCallerCanAssignGrants(
      normalizedTenantId,
      normalizedApproverId,
      validatedScopes.map((permissionTarget) => ({
        effect: 'ALLOW' as const,
        permissionTarget,
        scopeTier: 'TENANT' as const,
      })),
    );

    // Mint fresh lease expiration window at approval time (`now + ttlMinutes`)
    const approvedExpiresAt = new Date(
      Date.now() + existing.ttlMinutes * 60_000,
    );

    return this.authRbacRepo.approveBreakGlassLease(
      normalizedTenantId,
      normalizedLeaseId,
      normalizedApproverId,
      approvedExpiresAt,
    );
  }

  async revokeEmergencyLease(
    tenantId: string,
    leaseId: string,
    actorUserId: string,
    reason?: string,
  ): Promise<BreakGlassLeaseRecord> {
    const normalizedTenantId = tenantId?.trim() ?? '';
    const normalizedLeaseId = leaseId?.trim() ?? '';
    const normalizedActorId = actorUserId?.trim() ?? '';
    if (!normalizedTenantId || !normalizedLeaseId || !normalizedActorId) {
      throw new ForbiddenException(
        'Break-glass revocation requires valid tenant, lease, and actor context.',
      );
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (
      trimmedReason.length > 0 &&
      (trimmedReason.length < MIN_REVOKE_REASON_LENGTH ||
        trimmedReason.length > MAX_REVOKE_REASON_LENGTH)
    ) {
      throw new BadRequestException(
        `Break-glass revocation reason must be between ${MIN_REVOKE_REASON_LENGTH} and ${MAX_REVOKE_REASON_LENGTH} characters when provided.`,
      );
    }

    const existing = await this.authRbacRepo.findBreakGlassLeaseById(
      normalizedTenantId,
      normalizedLeaseId,
    );
    if (!existing || existing.tenantId !== normalizedTenantId) {
      throw new NotFoundException('Break-glass lease not found.');
    }

    if (existing.status === 'REVOKED') {
      throw new ConflictException('Break-glass lease is already revoked.');
    }

    if (
      existing.status !== 'PENDING_APPROVAL' &&
      existing.status !== 'APPROVED'
    ) {
      throw new ConflictException(
        `Break-glass lease cannot be revoked from status '${String(existing.status)}'.`,
      );
    }

    if (
      existing.status === 'APPROVED' &&
      !isValidUnexpiredDate(existing.expiresAt)
    ) {
      throw new ConflictException('Break-glass lease has already expired.');
    }

    if (!this.authRbacRepo.revokeBreakGlassLease) {
      throw new BadRequestException(
        'Break-glass lease revocation is not supported by the active repository.',
      );
    }

    return this.authRbacRepo.revokeBreakGlassLease(
      normalizedTenantId,
      normalizedLeaseId,
      normalizedActorId,
      trimmedReason || 'Manual early revocation',
    );
  }
}
