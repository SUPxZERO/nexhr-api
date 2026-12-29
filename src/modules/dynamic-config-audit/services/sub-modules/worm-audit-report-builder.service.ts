import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  buildUtf8BomCsv,
  sanitizeCsvCell,
} from '../../../../common/utils/csv-export.util';
import { DynamicRbacEngineService } from '../../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type AllowedReportEntity,
  type AppendWormAuditEntryInput,
  type ExportWormAuditLogsQuery,
  type IDynamicConfigRepository,
  type ListWormAuditLogsQuery,
  type PaginatedWormAuditLogsResult,
  type ReadOnlyReportQueryInput,
  type ReadOnlyReportQueryResult,
  type ReportScopeContext,
  type ReportScopeTier,
  type WormAuditEntryRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

const MAX_REPORT_LIMIT = 500;
const GENESIS_HASH = '0'.repeat(64);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/;

export const REPORT_ENTITY_DOMAIN_PERMISSION: Readonly<
  Record<AllowedReportEntity, string>
> = {
  employees: 'core-hr:employees:read',
  attendance_punches: 'attendance:punches:read',
  daily_attendance_summaries: 'attendance:summaries:read',
  leave_requests: 'leave:requests:read',
  payroll_cycles: 'payroll:cycles:read',
  worm_audit_logs: 'audit:worm:read',
  change_requests: 'config:snapshots:read',
  custom_field_definitions: 'config:custom-fields:read',
};

const SCOPE_RANK: Readonly<Record<ReportScopeTier, number>> = {
  SELF: 1,
  GROUP: 2,
  BRANCH: 3,
  TENANT: 4,
};

function minReportScope(
  a: ReportScopeTier,
  b: ReportScopeTier,
): ReportScopeTier {
  return SCOPE_RANK[a] <= SCOPE_RANK[b] ? a : b;
}

type ColumnKind =
  | 'uuid'
  | 'string'
  | 'int'
  | 'bigint'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'enum';

interface ReportColumnSchema {
  readonly kind: ColumnKind;
  readonly nullable?: boolean;
  readonly enumValues?: ReadonlySet<string>;
}

const PUNCH_SOURCE_VALUES = new Set([
  'DEVICE_WS',
  'ADMS',
  'TCP',
  'PWA',
  'QR',
  'TELEGRAM',
  'MANUAL_ADJUSTED',
]);
const FSM_STATE_VALUES = new Set([
  'CHECKED_IN',
  'MEAL_BREAK_OUT',
  'MEAL_BREAK_IN',
  'CHECKED_OUT',
  'OVERTIME_OUT',
]);
const ATTENDANCE_MODE_VALUES = new Set([
  'FIXED_SHIFT',
  'MULTI_SEGMENT_SPLIT',
  'CROSS_DAY_CONTINUOUS',
  'OPEN_FLEX_HOURS',
  'SINGLE_SCAN_PRESENCE',
  'N_SCAN_PRESENCE',
  'AUTO_MATCH_SHIFT_POOL',
  'EXEMPT_AUTO_PRESENT',
]);
const LEAVE_STATUS_VALUES = new Set([
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
]);
const PAYROLL_CYCLE_TYPE_VALUES = new Set([
  'MONTHLY',
  'BIMONTHLY_15D',
  'WEEKLY',
  'TEN_DAY',
  'OFF_CYCLE',
  'CUSTOM',
]);
const PAYROLL_CYCLE_STATUS_VALUES = new Set([
  'DRAFT',
  'CALCULATED',
  'RECONCILED',
  'APPROVED',
  'LOCKED',
  'PAID',
  'VOIDED',
]);
const CHANGE_REQUEST_STATUS_VALUES = new Set([
  'DRAFT',
  'SANDBOXED',
  'PENDING_APPROVAL',
  'APPROVED',
  'PUBLISHED',
  'REJECTED',
  'INVALIDATED',
  'CANCELLED',
]);

const REPORT_COLUMN_SCHEMAS: Readonly<
  Record<AllowedReportEntity, Readonly<Record<string, ReportColumnSchema>>>
> = {
  employees: {
    employeeId: { kind: 'uuid' },
    employeeCode: { kind: 'string' },
    fullNameEn: { kind: 'string' },
    fullNameKh: { kind: 'string' },
    branchId: { kind: 'uuid' },
    departmentId: { kind: 'uuid' },
    status: { kind: 'string' },
    hireDate: { kind: 'date' },
    terminationDate: { kind: 'date', nullable: true },
    createdAt: { kind: 'date' },
  },
  attendance_punches: {
    punchId: { kind: 'uuid' },
    employeeId: { kind: 'uuid' },
    branchId: { kind: 'uuid' },
    source: { kind: 'enum', enumValues: PUNCH_SOURCE_VALUES },
    fsmState: { kind: 'enum', nullable: true, enumValues: FSM_STATE_VALUES },
    punchedAt: { kind: 'date' },
    overtimeMinutes: { kind: 'int' },
    nightMinutes2205: { kind: 'int' },
    riskScore: { kind: 'int' },
    createdAt: { kind: 'date' },
  },
  daily_attendance_summaries: {
    summaryId: { kind: 'uuid' },
    employeeId: { kind: 'uuid' },
    workDate: { kind: 'date' },
    status: { kind: 'string' },
    attendanceMode: { kind: 'enum', enumValues: ATTENDANCE_MODE_VALUES },
    workedMinutes: { kind: 'int', nullable: true },
    dayNormalMinutes: { kind: 'int' },
    night2205NormalMinutes: { kind: 'int' },
    dayOtMinutes: { kind: 'int' },
    nightOt2205Minutes: { kind: 'int' },
    lateMinutes: { kind: 'int' },
    earlyLeaveMinutes: { kind: 'int' },
    createdAt: { kind: 'date' },
  },
  leave_requests: {
    leaveId: { kind: 'uuid' },
    employeeId: { kind: 'uuid' },
    leaveTypeId: { kind: 'uuid', nullable: true },
    startDate: { kind: 'date' },
    endDate: { kind: 'date' },
    totalDays: { kind: 'decimal' },
    status: { kind: 'enum', enumValues: LEAVE_STATUS_VALUES },
    createdAt: { kind: 'date' },
  },
  payroll_cycles: {
    cycleId: { kind: 'uuid' },
    branchId: { kind: 'uuid', nullable: true },
    cycleCode: { kind: 'string' },
    cycleType: { kind: 'enum', enumValues: PAYROLL_CYCLE_TYPE_VALUES },
    periodMonth: { kind: 'string' },
    serviceStartDate: { kind: 'date' },
    serviceEndDate: { kind: 'date' },
    cycleStatus: { kind: 'enum', enumValues: PAYROLL_CYCLE_STATUS_VALUES },
    lockedAt: { kind: 'date', nullable: true },
    createdAt: { kind: 'date' },
  },
  worm_audit_logs: {
    auditId: { kind: 'uuid' },
    tenantSeq: { kind: 'bigint' },
    actorUserId: { kind: 'uuid' },
    actorKind: { kind: 'string' },
    action: { kind: 'string' },
    entityType: { kind: 'string' },
    entityId: { kind: 'uuid', nullable: true },
    isStatutoryOverride: { kind: 'boolean' },
    prevHash: { kind: 'string' },
    rowHash: { kind: 'string' },
    createdAt: { kind: 'date' },
  },
  change_requests: {
    changeRequestId: { kind: 'uuid' },
    entityType: { kind: 'string' },
    entityId: { kind: 'string', nullable: true },
    baseVersion: { kind: 'int' },
    status: { kind: 'enum', enumValues: CHANGE_REQUEST_STATUS_VALUES },
    effectiveFrom: { kind: 'date' },
    requestedById: { kind: 'uuid' },
    createdAt: { kind: 'date' },
  },
  custom_field_definitions: {
    fieldDefId: { kind: 'uuid' },
    entityType: { kind: 'string' },
    fieldKey: { kind: 'string' },
    labelEn: { kind: 'string' },
    labelKh: { kind: 'string' },
    dataType: { kind: 'string' },
    sensitivity: { kind: 'string' },
    version: { kind: 'int' },
    createdAt: { kind: 'date' },
  },
};

const ALLOWED_REPORT_FIELDS: Record<AllowedReportEntity, ReadonlySet<string>> = {
  employees: new Set(Object.keys(REPORT_COLUMN_SCHEMAS.employees)),
  attendance_punches: new Set(
    Object.keys(REPORT_COLUMN_SCHEMAS.attendance_punches),
  ),
  daily_attendance_summaries: new Set(
    Object.keys(REPORT_COLUMN_SCHEMAS.daily_attendance_summaries),
  ),
  leave_requests: new Set(Object.keys(REPORT_COLUMN_SCHEMAS.leave_requests)),
  payroll_cycles: new Set(Object.keys(REPORT_COLUMN_SCHEMAS.payroll_cycles)),
  worm_audit_logs: new Set(Object.keys(REPORT_COLUMN_SCHEMAS.worm_audit_logs)),
  change_requests: new Set(Object.keys(REPORT_COLUMN_SCHEMAS.change_requests)),
  custom_field_definitions: new Set(
    Object.keys(REPORT_COLUMN_SCHEMAS.custom_field_definitions),
  ),
};

function validateAndCoerceFilterValue(
  entity: AllowedReportEntity,
  field: string,
  schema: ReportColumnSchema,
  value: unknown,
): unknown {
  if (value === null) {
    if (!schema.nullable) {
      throw new BadRequestException(
        `Filter "${field}" on report entity "${entity}" does not accept null.`,
      );
    }
    return null;
  }

  switch (schema.kind) {
    case 'uuid': {
      if (typeof value !== 'string' || !UUID_RE.test(value)) {
        throw new BadRequestException(
          `Filter "${field}" on report entity "${entity}" must be a valid UUID.`,
        );
      }
      return value;
    }

    case 'string': {
      if (typeof value !== 'string') {
        throw new BadRequestException(
          `Filter "${field}" on report entity "${entity}" must be a string.`,
        );
      }
      return value;
    }

    case 'boolean': {
      if (typeof value !== 'boolean') {
        throw new BadRequestException(
          `Filter "${field}" on report entity "${entity}" must be a boolean.`,
        );
      }
      return value;
    }

    case 'int': {
      if (typeof value === 'number' && Number.isSafeInteger(value)) {
        return value;
      }
      if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
        const parsed = Number.parseInt(value.trim(), 10);
        if (Number.isSafeInteger(parsed)) {
          return parsed;
        }
      }
      throw new BadRequestException(
        `Filter "${field}" on report entity "${entity}" must be a valid integer.`,
      );
    }

    case 'bigint': {
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      ) {
        return BigInt(value);
      }
      if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        return BigInt(value.trim());
      }
      throw new BadRequestException(
        `Filter "${field}" on report entity "${entity}" must be a non-negative integer or digit string.`,
      );
    }

    case 'decimal': {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
      if (
        typeof value === 'string' &&
        /^-?\d+(\.\d+)?$/.test(value.trim())
      ) {
        return value.trim();
      }
      throw new BadRequestException(
        `Filter "${field}" on report entity "${entity}" must be a valid decimal number.`,
      );
    }

    case 'date': {
      if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return value;
      }
      if (
        typeof value === 'string' &&
        (ISO_DATE_ONLY_RE.test(value.trim()) ||
          ISO_DATETIME_RE.test(value.trim()))
      ) {
        const normalized = ISO_DATE_ONLY_RE.test(value.trim())
          ? `${value.trim()}T00:00:00.000Z`
          : value.trim();
        const parsed = new Date(normalized);
        if (!Number.isNaN(parsed.getTime())) {
          return parsed;
        }
      }
      throw new BadRequestException(
        `Filter "${field}" on report entity "${entity}" must be a valid ISO-8601 date or datetime string.`,
      );
    }

    case 'enum': {
      if (typeof value !== 'string' || !schema.enumValues?.has(value)) {
        const allowed = schema.enumValues
          ? Array.from(schema.enumValues).join(', ')
          : '';
        throw new BadRequestException(
          `Filter "${field}" on report entity "${entity}" must be one of: ${allowed}.`,
        );
      }
      return value;
    }
  }
}

function sanitizeRowsBigInt(
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(row)) {
      out[key] = typeof val === 'bigint' ? val.toString() : val;
    }
    return out;
  });
}

export interface ChainVerificationResult {
  valid: boolean;
  entryCount: number;
  headHash: string | null;
  brokenAtId: string | null;
  reason: string;
}

export interface ReportCsvExportResult {
  filename: string;
  mimeType: 'text/csv; charset=utf-8';
  rowCount: number;
  csv: string;
}

export interface WormAuditLogsCsvExportResult {
  filename: string;
  mimeType: 'text/csv; charset=utf-8';
  rowCount: number;
  chainHeadHash: string;
  csv: string;
}

export const WORM_AUDIT_EXPORT_CSV_HEADERS = [
  'tenantSeq',
  'auditId',
  'createdAt',
  'action',
  'entityType',
  'entityId',
  'actorUserId',
  'actorKind',
  'isStatutoryOverride',
  'summaryEn',
  'summaryKh',
  'prevHash',
  'rowHash',
] as const;

/**
 * Neutralizes CWE-1236 spreadsheet formula injection (including leading whitespace,
 * tabs, CR, and LF) and applies RFC 4180 quoting using the canonical Wave 1 utility.
 */
export function escapeCsvCell(value: unknown): string {
  return sanitizeCsvCell(value);
}

/**
 * Builds an RFC 4180 CSV with an explicit leading UTF-8 BOM (`\uFEFF`) and
 * CWE-1236 neutralization via the canonical Wave 1 `buildUtf8BomCsv` helper.
 */
export function buildRfc4180Csv(
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
  maxRows: number = DEFAULT_MAX_EXPORT_ROWS,
): string {
  const matrix = rows.map((row) => columns.map((col) => row[col]));
  return buildUtf8BomCsv(columns, matrix, { maxRows });
}

@Injectable()
export class WormAuditReportBuilderService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    @Optional()
    private readonly dynamicRbac?: DynamicRbacEngineService,
  ) {}

  listAuditLogs(
    query: ListWormAuditLogsQuery,
  ): Promise<PaginatedWormAuditLogsResult> {
    return this.repository.listWormAuditLogs({
      ...query,
      ...(query.page !== undefined ? { page: Math.max(1, query.page) } : {}),
      limit: Math.min(Math.max(1, query.limit), MAX_REPORT_LIMIT),
    });
  }

  async exportWormAuditLogsCsv(
    query: Omit<ExportWormAuditLogsQuery, 'maxRows'>,
  ): Promise<WormAuditLogsCsvExportResult> {
    let items: WormAuditEntryRecord[];
    let chainHeadHash: string;

    if (this.repository.listWormAuditLogsForExport) {
      const exported = await this.repository.listWormAuditLogsForExport({
        ...query,
        maxRows: DEFAULT_MAX_EXPORT_ROWS,
      });
      items = exported.items;
      chainHeadHash = exported.chainHeadHash;
    } else {
      const [page, verify] = await Promise.all([
        this.repository.listWormAuditLogs({
          ...query,
          limit: MAX_REPORT_LIMIT,
        }),
        this.verifyTenantWormChain(query.tenantId),
      ]);
      items = page.items;
      chainHeadHash = verify.headHash ?? GENESIS_HASH;
    }

    const rows = items.map((item) => [
      item.tenantSeq,
      item.auditId,
      item.createdAt,
      item.action,
      item.entityType,
      item.entityId ?? '',
      item.actorUserId,
      item.actorKind,
      item.isStatutoryOverride ? 'true' : 'false',
      item.summaryEn ?? '',
      item.summaryKh ?? '',
      item.prevHash,
      item.rowHash,
    ]);

    const csv = buildUtf8BomCsv(WORM_AUDIT_EXPORT_CSV_HEADERS, rows, {
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });

    return {
      filename: 'nexhr-worm-audit-logs.csv',
      mimeType: 'text/csv; charset=utf-8',
      rowCount: items.length,
      chainHeadHash,
      csv,
    };
  }

  async exportReportCsv(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReportCsvExportResult> {
    const result = await this.runReportQuery(input);
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const csv = buildRfc4180Csv(input.selectFields, result.rows);
    return {
      filename: `${result.entity}_export_${dateStamp}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      rowCount: result.rows.length,
      csv,
    };
  }

  async verifyTenantWormChain(
    tenantId: string,
  ): Promise<ChainVerificationResult> {
    const verification = await this.repository.verifyWormAuditChainDb(tenantId);
    const resolvedHeadHash =
      verification.headHash !== undefined
        ? verification.headHash
        : verification.isValid && verification.totalRows === 0
          ? GENESIS_HASH
          : null;

    return {
      valid: verification.isValid,
      entryCount: verification.totalRows,
      headHash: resolvedHeadHash,
      brokenAtId: verification.brokenAuditId,
      reason: verification.reason,
    };
  }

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
    if (entries.length === 0) {
      return {
        valid: true,
        entryCount: 0,
        headHash: GENESIS_HASH,
        brokenAtId: null,
        reason: 'Empty audit chain.',
      };
    }

    const firstSeqRaw = entries[0].tenantSeq.trim();
    if (!/^\d+$/.test(firstSeqRaw)) {
      return {
        valid: false,
        entryCount: entries.length,
        headHash: null,
        brokenAtId: entries[0].auditId,
        reason: `Invalid tenantSeq "${entries[0].tenantSeq}" at auditId=${entries[0].auditId}.`,
      };
    }

    const firstPrev = entries[0].prevHash.trim();
    if (firstSeqRaw === '1' && firstPrev !== GENESIS_HASH) {
      return {
        valid: false,
        entryCount: entries.length,
        headHash: null,
        brokenAtId: entries[0].auditId,
        reason: `Genesis prevHash mismatch at auditId=${entries[0].auditId}.`,
      };
    }

    if (BigInt(firstSeqRaw) !== 1n) {
      return {
        valid: false,
        entryCount: entries.length,
        headHash: null,
        brokenAtId: entries[0].auditId,
        reason: `Missing genesis entry: chain starts at tenantSeq=${firstSeqRaw} (auditId=${entries[0].auditId}).`,
      };
    }

    if (!entries[0].rowHash.trim()) {
      return {
        valid: false,
        entryCount: entries.length,
        headHash: null,
        brokenAtId: entries[0].auditId,
        reason: `Empty rowHash at auditId=${entries[0].auditId}.`,
      };
    }

    let prevSeq = BigInt(firstSeqRaw);
    for (let i = 1; i < entries.length; i += 1) {
      const currentSeqRaw = entries[i].tenantSeq.trim();
      if (!/^\d+$/.test(currentSeqRaw)) {
        return {
          valid: false,
          entryCount: entries.length,
          headHash: entries[i - 1].rowHash.trim() || null,
          brokenAtId: entries[i].auditId,
          reason: `Invalid tenantSeq "${entries[i].tenantSeq}" at auditId=${entries[i].auditId}.`,
        };
      }

      const currentSeq = BigInt(currentSeqRaw);
      if (currentSeq !== prevSeq + 1n) {
        return {
          valid: false,
          entryCount: entries.length,
          headHash: entries[i - 1].rowHash.trim() || null,
          brokenAtId: entries[i].auditId,
          reason: `Sequence gap or disorder detected at auditId=${entries[i].auditId} (expected tenantSeq=${(prevSeq + 1n).toString()}, got ${currentSeq.toString()}).`,
        };
      }

      const prevRowHash = entries[i - 1].rowHash.trim();
      const currentPrevHash = entries[i].prevHash.trim();
      if (!prevRowHash || currentPrevHash !== prevRowHash) {
        return {
          valid: false,
          entryCount: entries.length,
          headHash: prevRowHash || null,
          brokenAtId: entries[i].auditId,
          reason: `prevHash chain break at auditId=${entries[i].auditId}.`,
        };
      }

      if (!entries[i].rowHash.trim()) {
        return {
          valid: false,
          entryCount: entries.length,
          headHash: prevRowHash || null,
          brokenAtId: entries[i].auditId,
          reason: `Empty rowHash at auditId=${entries[i].auditId}.`,
        };
      }

      prevSeq = currentSeq;
    }

    const headHash = entries[entries.length - 1].rowHash.trim();
    return {
      valid: true,
      entryCount: entries.length,
      headHash,
      brokenAtId: null,
      reason: 'In-memory prevHash links intact.',
    };
  }

  async runReportQuery(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReadOnlyReportQueryResult> {
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_REPORT_FIELDS, input.entity)) {
      throw new BadRequestException(
        `Report entity "${String(input.entity)}" is not allowlisted. Allowed entities: ${Object.keys(ALLOWED_REPORT_FIELDS).sort().join(', ')}.`,
      );
    }
    const allowedFields = ALLOWED_REPORT_FIELDS[input.entity];

    const allowedList = Array.from(allowedFields).sort().join(', ');

    if (input.selectFields.length === 0) {
      throw new BadRequestException(
        `selectFields must include at least one field. Allowed fields for "${input.entity}": ${allowedList}.`,
      );
    }

    for (const field of input.selectFields) {
      if (!allowedFields.has(field)) {
        throw new BadRequestException(
          `Field "${field}" is not allowlisted on report entity "${input.entity}". Allowed fields: ${allowedList}.`,
        );
      }
    }

    if (input.orderBy && !allowedFields.has(input.orderBy.field)) {
      throw new BadRequestException(
        `orderBy field "${input.orderBy.field}" is not allowlisted on report entity "${input.entity}". Allowed fields: ${allowedList}.`,
      );
    }

    let validatedFilters: Record<string, unknown> | undefined;
    if (input.filters) {
      validatedFilters = {};
      const entitySchema = REPORT_COLUMN_SCHEMAS[input.entity];
      for (const [filterField, rawVal] of Object.entries(input.filters)) {
        if (!allowedFields.has(filterField)) {
          throw new BadRequestException(
            `Filter field "${filterField}" is not allowlisted on report entity "${input.entity}". Allowed fields: ${allowedList}.`,
          );
        }
        validatedFilters[filterField] = validateAndCoerceFilterValue(
          input.entity,
          filterField,
          entitySchema[filterField],
          rawVal,
        );
      }
    }

    const resolvedScopeContext = await this.enforceDomainRbacAndResolveScope(
      input.tenantId,
      input.entity,
      input.scopeContext,
    );

    const boundedLimit = Math.min(Math.max(1, input.limit), MAX_REPORT_LIMIT);
    const boundedOffset = Math.max(0, input.offset);

    const result = await this.repository.executeReadOnlyReportQuery({
      ...input,
      ...(validatedFilters !== undefined ? { filters: validatedFilters } : {}),
      ...(resolvedScopeContext ? { scopeContext: resolvedScopeContext } : {}),
      limit: boundedLimit,
      offset: boundedOffset,
    });

    return {
      ...result,
      rows: sanitizeRowsBigInt(result.rows),
    };
  }

  private async enforceDomainRbacAndResolveScope(
    tenantId: string,
    entity: AllowedReportEntity,
    callerScope?: ReportScopeContext,
  ): Promise<ReportScopeContext | undefined> {
    if (!callerScope) {
      return undefined;
    }

    let effectiveScope: ReportScopeTier = callerScope.effectiveScope;
    const requiredDomainPermission = REPORT_ENTITY_DOMAIN_PERMISSION[entity];

    if (this.dynamicRbac) {
      const domainDecision = await this.dynamicRbac.evaluatePermission({
        tenantId,
        userId: callerScope.actorUserId,
        permissionTarget: requiredDomainPermission,
        requestedScope: 'SELF',
        ...(entity === 'worm_audit_logs'
          ? { fieldSensitivity: 'Sensitive' as const }
          : {}),
        context: {
          actorEmployeeId: callerScope.actorEmployeeId,
          branchId: callerScope.actorBranchId,
          departmentId: callerScope.actorDepartmentId,
        },
      });

      if (!domainDecision.allowed || !domainDecision.effectiveScope) {
        throw new ForbiddenException(
          `Access denied (${domainDecision.decisionCode}) for report entity "${entity}" (requires ${requiredDomainPermission}).`,
        );
      }

      effectiveScope = minReportScope(
        callerScope.effectiveScope,
        domainDecision.effectiveScope,
      );
    }

    if (effectiveScope === 'BRANCH' && !callerScope.actorBranchId) {
      throw new ForbiddenException(
        `BRANCH scope report query on "${entity}" requires an assigned employee branch.`,
      );
    }

    if (effectiveScope === 'GROUP' && !callerScope.actorDepartmentId) {
      throw new ForbiddenException(
        `GROUP scope report query on "${entity}" requires an assigned employee department.`,
      );
    }

    if (
      effectiveScope === 'SELF' &&
      (entity === 'attendance_punches' ||
        entity === 'daily_attendance_summaries' ||
        entity === 'leave_requests') &&
      !callerScope.actorEmployeeId
    ) {
      throw new ForbiddenException(
        `SELF scope report query on "${entity}" requires a linked employee profile.`,
      );
    }

    if (
      entity === 'payroll_cycles' &&
      (effectiveScope === 'SELF' || effectiveScope === 'GROUP')
    ) {
      throw new ForbiddenException(
        `Insufficient scope (${effectiveScope}) to query report entity "payroll_cycles" (requires BRANCH or TENANT scope).`,
      );
    }

    return {
      ...callerScope,
      effectiveScope,
    };
  }
}
