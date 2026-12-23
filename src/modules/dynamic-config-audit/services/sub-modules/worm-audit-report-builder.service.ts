import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type AllowedReportEntity,
  type AppendWormAuditEntryInput,
  type IDynamicConfigRepository,
  type ReadOnlyReportQueryInput,
  type ReadOnlyReportQueryResult,
  type WormAuditEntryRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

const MAX_REPORT_LIMIT = 500;

const ALLOWED_REPORT_FIELDS: Record<AllowedReportEntity, ReadonlySet<string>> = {
  employees: new Set([
    'employeeId',
    'employeeCode',
    'fullNameEn',
    'fullNameKh',
    'branchId',
    'departmentId',
    'status',
    'hireDate',
    'terminationDate',
    'createdAt',
  ]),
  attendance_punches: new Set([
    'punchId',
    'employeeId',
    'branchId',
    'source',
    'fsmState',
    'punchedAt',
    'overtimeMinutes',
    'nightMinutes2205',
    'riskScore',
    'createdAt',
  ]),
  daily_attendance_summaries: new Set([
    'summaryId',
    'employeeId',
    'workDate',
    'status',
    'attendanceMode',
    'workedMinutes',
    'dayNormalMinutes',
    'night2205NormalMinutes',
    'dayOtMinutes',
    'nightOt2205Minutes',
    'lateMinutes',
    'earlyLeaveMinutes',
    'createdAt',
  ]),
  leave_requests: new Set([
    'leaveId',
    'employeeId',
    'leaveTypeId',
    'startDate',
    'endDate',
    'totalDays',
    'status',
    'createdAt',
  ]),
  payroll_cycles: new Set([
    'cycleId',
    'branchId',
    'cycleCode',
    'cycleType',
    'periodMonth',
    'serviceStartDate',
    'serviceEndDate',
    'cycleStatus',
    'lockedAt',
    'createdAt',
  ]),
  worm_audit_logs: new Set([
    'auditId',
    'tenantSeq',
    'actorUserId',
    'actorKind',
    'action',
    'entityType',
    'entityId',
    'isStatutoryOverride',
    'prevHash',
    'rowHash',
    'createdAt',
  ]),
  change_requests: new Set([
    'changeRequestId',
    'entityType',
    'entityId',
    'baseVersion',
    'status',
    'effectiveFrom',
    'requestedById',
    'createdAt',
  ]),
  custom_field_definitions: new Set([
    'fieldDefId',
    'entityType',
    'fieldKey',
    'labelEn',
    'labelKh',
    'dataType',
    'sensitivity',
    'version',
    'createdAt',
  ]),
};

export interface ChainVerificationResult {
  valid: boolean;
  checkedCount: number;
  brokenAtAuditId: string | null;
}

@Injectable()
export class WormAuditReportBuilderService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
  ) {}

  async appendAuditEntry(
    input: AppendWormAuditEntryInput,
  ): Promise<WormAuditEntryRecord> {
    if (!input.action.trim()) {
      throw new BadRequestException('WORM audit action must be non-empty.');
    }
    if (!input.entityType.trim()) {
      throw new BadRequestException('WORM audit entityType must be non-empty.');
    }
    return this.repository.appendWormAuditEntry(input);
  }

  verifyChainLinks(entries: WormAuditEntryRecord[]): ChainVerificationResult {
    for (let i = 1; i < entries.length; i += 1) {
      if (entries[i].prevHash !== entries[i - 1].rowHash) {
        return {
          valid: false,
          checkedCount: i + 1,
          brokenAtAuditId: entries[i].auditId,
        };
      }
    }

    return {
      valid: true,
      checkedCount: entries.length,
      brokenAtAuditId: null,
    };
  }

  async runReportQuery(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReadOnlyReportQueryResult> {
    const allowedFields = ALLOWED_REPORT_FIELDS[input.entity];
    if (!allowedFields) {
      throw new BadRequestException(
        `Report entity "${String(input.entity)}" is not allowlisted.`,
      );
    }

    if (input.selectFields.length === 0) {
      throw new BadRequestException('selectFields must include at least one field.');
    }

    for (const field of input.selectFields) {
      if (!allowedFields.has(field)) {
        throw new BadRequestException(
          `Field "${field}" is not allowlisted on report entity "${input.entity}".`,
        );
      }
    }

    if (input.orderBy && !allowedFields.has(input.orderBy.field)) {
      throw new BadRequestException(
        `orderBy field "${input.orderBy.field}" is not allowlisted on report entity "${input.entity}".`,
      );
    }

    if (input.filters) {
      for (const filterField of Object.keys(input.filters)) {
        if (!allowedFields.has(filterField)) {
          throw new BadRequestException(
            `Filter field "${filterField}" is not allowlisted on report entity "${input.entity}".`,
          );
        }
      }
    }

    const boundedLimit = Math.min(Math.max(1, input.limit), MAX_REPORT_LIMIT);
    const boundedOffset = Math.max(0, input.offset);

    return this.repository.executeReadOnlyReportQuery({
      ...input,
      limit: boundedLimit,
      offset: boundedOffset,
    });
  }
}
